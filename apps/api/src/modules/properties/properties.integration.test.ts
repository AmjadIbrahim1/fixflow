import { assets, unitMembers } from '@fixflow/db';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';

import { PropertyService } from './service.js';

/**
 * The property hierarchy over HTTP (P4-T2).
 *
 * What these tests are for, beyond "the handler returns 200":
 *
 *  - **Authorisation is per action, not per module.** Reading the hierarchy is
 *    something a resident must be able to do; creating a property is not. The
 *    refusal is asserted, not assumed.
 *  - **Cursor pagination is stable under inserts.** An offset page would skip a
 *    row when a property is created between two page fetches, which is the bug
 *    that silently hides a building from an operator.
 *  - **Restore is not a free undo.** A soft-deleted property hands its unique
 *    code back to the tenant, so restoring it after someone reused the code has
 *    to fail with the conflicting field named (edgeCases E98).
 *  - **A unit's people are not a text field.** Linking a member, promoting a
 *    second primary, and unlinking the last one are all asserted, because
 *    "vacant" is derived from them.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
const PASSWORD = 'correct horse battery';

describe('properties, buildings, and units', () => {
  let tdb: TestDatabase;
  let properties: PropertyService;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    emailQueue = new InMemoryEmailQueue();
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });
    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });
    properties = new PropertyService({ db: tdb.db });

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations,
        memberships,
        properties,
        sessionCookie: new SessionCookie({
          name: 'ff_session',
          secret: 'test-session-secret-at-least-32-characters',
          secure: false,
          maxAgeSeconds: 3_600,
        }),
      },
      enableDocs: false,
    });
  });

  async function signIn(email: string) {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: `User ${email}`, email, password: PASSWORD, locale: 'en' });
    // Only the token's hash is stored, so the link is read from the queue the
    // service actually wrote to — the same way a person reads their inbox.
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    const token = new URL(message?.data['verifyUrl'] ?? '').searchParams.get('token') ?? '';
    await request(app).post('/api/v1/auth/verify-email').send({ token });

    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
    return agent;
  }

  /** A tenant whose creator is its `org_admin`, i.e. a caller with every permission. */
  async function createTenant(agent: Awaited<ReturnType<typeof signIn>>, slug: string) {
    const created = await agent.post('/api/v1/organizations').send({ name: `Org ${slug}`, slug });
    expect(created.status).toBe(201);
    return created.body.organization.id as string;
  }

  async function getMembershipId(agent: Awaited<ReturnType<typeof signIn>>): Promise<string> {
    const me = await agent.get('/api/v1/memberships/me');
    return me.body.data.membershipId as string;
  }

  it('lets an org_admin build property → building → unit and returns it nested', async () => {
    const admin = await signIn('admin@example.test');
    const organizationId = await createTenant(admin, 'nile');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Nile Tower', code: 'NT-1', city: 'Cairo' });
    expect(property.status).toBe(201);
    expect(property.body.name).toBe('Nile Tower');

    const building = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A', floors: 8 });
    expect(building.status).toBe(201);

    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${building.body.id}/units`)
      .send({ label: 'A-101', floor: 2, bedrooms: 3 });
    expect(unit.status).toBe(201);
    expect(unit.body.status).toBe('vacant');

    const detail = await admin.get(
      `/api/v1/organizations/${organizationId}/properties/${property.body.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.property.id).toBe(property.body.id);
    expect(detail.body.buildings).toHaveLength(1);
    expect(detail.body.buildings[0].unitCount).toBe(1);
  });

  it('refuses property creation to a resident', async () => {
    const admin = await signIn('admin2@example.test');
    const organizationId = await createTenant(admin, 'nile-two');

    const resident = await signIn('resident2@example.test');
    await resident.post('/api/v1/memberships/join').send({ organizationId });
    const pending = await resident.get('/api/v1/memberships/me');
    await admin
      .post(
        `/api/v1/organizations/${organizationId}/members/${pending.body.data.membershipId}/approve`,
      )
      .send({});

    const refused = await resident
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Sneaky', code: 'SN-1' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');

    // …but reading is allowed: a resident needs to know where they live.
    const listed = await resident.get(`/api/v1/organizations/${organizationId}/properties`);
    expect(listed.status).toBe(200);
  });

  it('refuses the deleted view to a resident', async () => {
    const admin = await signIn('admin3@example.test');
    const organizationId = await createTenant(admin, 'nile-three');

    const resident = await signIn('resident3@example.test');
    await resident.post('/api/v1/memberships/join').send({ organizationId });
    const pending = await resident.get('/api/v1/memberships/me');
    await admin
      .post(
        `/api/v1/organizations/${organizationId}/members/${pending.body.data.membershipId}/approve`,
      )
      .send({});

    const refused = await resident.get(
      `/api/v1/organizations/${organizationId}/properties?includeDeleted=true`,
    );
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');
  });

  it('rejects a duplicate code with a stable conflict code', async () => {
    const admin = await signIn('admin4@example.test');
    const organizationId = await createTenant(admin, 'nile-four');

    await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'One', code: 'SAME' });
    const duplicate = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Two', code: 'SAME' });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('CONFLICT');
  });

  it('pages with a cursor that does not shift when a row is inserted', async () => {
    const admin = await signIn('admin5@example.test');
    const organizationId = await createTenant(admin, 'nile-five');

    for (const code of ['C-1', 'C-2', 'C-3']) {
      const created = await admin
        .post(`/api/v1/organizations/${organizationId}/properties`)
        .send({ name: `Property ${code}`, code });
      expect(created.status).toBe(201);
    }

    const firstPage = await admin.get(`/api/v1/organizations/${organizationId}/properties?limit=2`);
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.data).toHaveLength(2);
    expect(typeof firstPage.body.nextCursor).toBe('string');

    // A property created *after* page one must not push a row onto page two.
    await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Inserted later', code: 'C-4' });

    const secondPage = await admin.get(
      `/api/v1/organizations/${organizationId}/properties?limit=2&cursor=${encodeURIComponent(
        firstPage.body.nextCursor,
      )}`,
    );
    expect(secondPage.status).toBe(200);
    const firstIds = firstPage.body.data.map((row: { id: string }) => row.id);
    const secondIds = secondPage.body.data.map((row: { id: string }) => row.id);
    expect(secondIds).toHaveLength(1);
    expect(secondIds.some((id: string) => firstIds.includes(id))).toBe(false);
    expect(secondPage.body.nextCursor).toBeNull();
  });

  it('hides a soft-deleted property from the list until asked for it', async () => {
    const admin = await signIn('admin6@example.test');
    const organizationId = await createTenant(admin, 'nile-six');

    const created = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Retired', code: 'RET-1' });
    const removed = await admin.delete(
      `/api/v1/organizations/${organizationId}/properties/${created.body.id}`,
    );
    expect(removed.status).toBe(204);

    const live = await admin.get(`/api/v1/organizations/${organizationId}/properties`);
    expect(live.body.data).toHaveLength(0);

    const all = await admin.get(
      `/api/v1/organizations/${organizationId}/properties?includeDeleted=true`,
    );
    expect(all.body.data).toHaveLength(1);
    expect(all.body.data[0].deletedAt).not.toBeNull();
  });

  it('refuses to restore a property whose code was taken meanwhile', async () => {
    const admin = await signIn('admin7@example.test');
    const organizationId = await createTenant(admin, 'nile-seven');

    const first = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'First', code: 'DUP-1' });
    await admin.delete(`/api/v1/organizations/${organizationId}/properties/${first.body.id}`);

    // The code is free again while the row is deleted, so this succeeds.
    const second = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Second', code: 'DUP-1' });
    expect(second.status).toBe(201);

    const restore = await admin.post(
      `/api/v1/organizations/${organizationId}/properties/${first.body.id}/restore`,
    );
    expect(restore.status).toBe(409);
    expect(restore.body.error.code).toBe('RESTORE_CONFLICT');
    expect(restore.body.error.details[0].path).toBe('code');
  });

  it('restores a property when nothing conflicts', async () => {
    const admin = await signIn('admin8@example.test');
    const organizationId = await createTenant(admin, 'nile-eight');

    const created = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Back', code: 'BACK-1' });
    await admin.delete(`/api/v1/organizations/${organizationId}/properties/${created.body.id}`);

    const restored = await admin.post(
      `/api/v1/organizations/${organizationId}/properties/${created.body.id}/restore`,
    );
    expect(restored.status).toBe(200);
    expect(restored.body.property.deletedAt).toBeNull();
  });

  it("answers 404 for another tenant's property", async () => {
    const adminA = await signIn('adminA@example.test');
    const organizationA = await createTenant(adminA, 'tenant-a');
    const property = await adminA
      .post(`/api/v1/organizations/${organizationA}/properties`)
      .send({ name: 'Private', code: 'PRIV-1' });

    const adminB = await signIn('adminB@example.test');
    const organizationB = await createTenant(adminB, 'tenant-b');

    const peek = await adminB.get(
      `/api/v1/organizations/${organizationB}/properties/${property.body.id}`,
    );
    expect(peek.status).toBe(404);
    expect(peek.body.error.code).toBe('NOT_FOUND');
  });

  it('returns a unit with its people and its assets', async () => {
    const admin = await signIn('admin9@example.test');
    const organizationId = await createTenant(admin, 'nile-nine');
    const membershipId = await getMembershipId(admin);

    const propertyRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Tower', code: 'TW-1' });
    const buildingRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${propertyRow.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unitRow = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${buildingRow.body.id}/units`)
      .send({ label: 'A-1' });

    const linked = await admin
      .post(`/api/v1/organizations/${organizationId}/units/${unitRow.body.id}/members`)
      .send({ memberId: membershipId, relation: 'owner', isPrimary: true });
    expect(linked.status).toBe(201);

    await tdb.db.insert(assets).values({
      tenantId: organizationId,
      propertyId: propertyRow.body.id,
      unitId: unitRow.body.id,
      category: 'HVAC',
      name: 'Split 12k',
      serial: 'SN-9',
    });

    const detail = await admin.get(
      `/api/v1/organizations/${organizationId}/units/${unitRow.body.id}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.members).toHaveLength(1);
    expect(detail.body.members[0].relation).toBe('owner');
    expect(detail.body.members[0].isPrimary).toBe(true);
    expect(detail.body.assets).toHaveLength(1);
    expect(detail.body.property.code).toBe('TW-1');
  });

  it('keeps exactly one primary member per unit', async () => {
    const admin = await signIn('admin10@example.test');
    const organizationId = await createTenant(admin, 'nile-ten');
    const firstMember = await getMembershipId(admin);

    const resident = await signIn('resident10@example.test');
    await resident.post('/api/v1/memberships/join').send({ organizationId });
    const pending = await resident.get('/api/v1/memberships/me');
    const secondMember = pending.body.data.membershipId as string;
    await admin
      .post(`/api/v1/organizations/${organizationId}/members/${secondMember}/approve`)
      .send({});

    const propertyRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Tower', code: 'TW-2' });
    const buildingRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${propertyRow.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unitRow = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${buildingRow.body.id}/units`)
      .send({ label: 'A-1' });

    await admin
      .post(`/api/v1/organizations/${organizationId}/units/${unitRow.body.id}/members`)
      .send({ memberId: firstMember, relation: 'owner', isPrimary: true });
    await admin
      .post(`/api/v1/organizations/${organizationId}/units/${unitRow.body.id}/members`)
      .send({ memberId: secondMember, relation: 'tenant', isPrimary: true });

    const rows = await tdb.db
      .select()
      .from(unitMembers)
      .where(eq(unitMembers.unitId, unitRow.body.id));
    expect(rows.filter((row) => row.isPrimary)).toHaveLength(1);
    expect(rows.find((row) => row.isPrimary)?.memberId).toBe(secondMember);
  });

  it('returns a unit to vacant when its last member is unlinked', async () => {
    const admin = await signIn('admin11@example.test');
    const organizationId = await createTenant(admin, 'nile-eleven');
    const membershipId = await getMembershipId(admin);

    const propertyRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Tower', code: 'TW-3' });
    const buildingRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${propertyRow.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unitRow = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${buildingRow.body.id}/units`)
      .send({ label: 'A-1' });
    const link = await admin
      .post(`/api/v1/organizations/${organizationId}/units/${unitRow.body.id}/members`)
      .send({ memberId: membershipId, isPrimary: true });

    const afterLink = await admin.get(
      `/api/v1/organizations/${organizationId}/units/${unitRow.body.id}`,
    );
    expect(afterLink.body.unit.status).toBe('occupied');

    const unlinked = await admin.delete(
      `/api/v1/organizations/${organizationId}/units/${unitRow.body.id}/members/${link.body.id}`,
    );
    expect(unlinked.status).toBe(204);

    const afterUnlink = await admin.get(
      `/api/v1/organizations/${organizationId}/units/${unitRow.body.id}`,
    );
    expect(afterUnlink.body.unit.status).toBe('vacant');
    expect(afterUnlink.body.members).toHaveLength(0);
  });

  it('moves a unit to another building without changing its id', async () => {
    const admin = await signIn('admin12@example.test');
    const organizationId = await createTenant(admin, 'nile-twelve');

    const propertyRow = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Tower', code: 'TW-4' });
    const first = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${propertyRow.body.id}/buildings`)
      .send({ name: 'Block A' });
    const second = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${propertyRow.body.id}/buildings`)
      .send({ name: 'Block B' });
    const unitRow = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${first.body.id}/units`)
      .send({ label: 'A-1' });

    const moved = await admin
      .patch(`/api/v1/organizations/${organizationId}/units/${unitRow.body.id}`)
      .send({ buildingId: second.body.id });

    expect(moved.status).toBe(200);
    expect(moved.body.id).toBe(unitRow.body.id);
    expect(moved.body.buildingId).toBe(second.body.id);
  });

  it('refuses to link a member of another organization', async () => {
    const adminA = await signIn('adminA2@example.test');
    const organizationA = await createTenant(adminA, 'tenant-c');
    const propertyRow = await adminA
      .post(`/api/v1/organizations/${organizationA}/properties`)
      .send({ name: 'Tower', code: 'TW-5' });
    const buildingRow = await adminA
      .post(`/api/v1/organizations/${organizationA}/properties/${propertyRow.body.id}/buildings`)
      .send({ name: 'Block A' });
    const unitRow = await adminA
      .post(`/api/v1/organizations/${organizationA}/buildings/${buildingRow.body.id}/units`)
      .send({ label: 'A-1' });

    const adminB = await signIn('adminB2@example.test');
    await createTenant(adminB, 'tenant-d');
    const foreignMembershipId = await getMembershipId(adminB);

    const refused = await adminA
      .post(`/api/v1/organizations/${organizationA}/units/${unitRow.body.id}/members`)
      .send({ memberId: foreignMembershipId });
    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('NOT_FOUND');
  });
});
