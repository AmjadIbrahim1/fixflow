import { assets } from '@fixflow/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { createTenantFlow } from '../../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { ActivityService } from '../maintenance/activity.js';
import { CommentService } from '../maintenance/comments.js';
import { MaintenanceService } from '../maintenance/service.js';
import { MembershipService } from '../memberships/service.js';
import { OrganizationService } from '../organizations/service.js';
import { PropertyService } from '../properties/service.js';

import { AssetService } from './service.js';

/**
 * Assets over HTTP (P4-T3).
 *
 * The interesting behaviour is not "create returns 201". It is:
 *
 *  - **An asset cannot point outside its own property, or outside its own
 *    tenant.** The first is a rule no composite foreign key can express (P4-T1
 *    ruling), so it has to be tested at the layer that enforces it; the second is
 *    the tenancy line.
 *  - **Retiring is not deleting.** A retired asset must vanish from the picker
 *    used to open new work and stay visible on everything it is attached to
 *    (edgeCases E37).
 *  - **The history is the asset's own requests, and only its own.** A lift's page
 *    must show every job filed against the lift — cancelled ones included — and
 *    must not borrow a job that was filed against the pump beside it.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('assets', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: ReturnType<typeof createTenantFlow>;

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

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        assets: new AssetService({ db: tdb.db }),
        // The history is built from rows the request module writes, so this suite
        // mounts that module and files real requests rather than inserting rows.
        maintenance: new MaintenanceService({ db: tdb.db }),
        comments: new CommentService({ db: tdb.db }),
        activity: new ActivityService({ db: tdb.db }),
        sessionCookie: new SessionCookie({
          name: 'ff_session',
          secret: 'test-session-secret-at-least-32-characters',
          secure: false,
          maxAgeSeconds: 3_600,
        }),
      },
      enableDocs: false,
    });
    flow = createTenantFlow(app, emailQueue);
  });

  /** A tenant with one property, two buildings, and a unit in each. */
  async function fixture() {
    const admin = await flow.signIn('assets-admin@example.test');
    const organizationId = await flow.createTenant(admin, 'assets-tenant');

    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: 'Nile Tower', code: 'AT-1' });
    expect(property.status).toBe(201);

    const firstBuilding = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block A' });
    const secondBuilding = await admin
      .post(`/api/v1/organizations/${organizationId}/properties/${property.body.id}/buildings`)
      .send({ name: 'Block B' });

    const unit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${firstBuilding.body.id}/units`)
      .send({ label: 'A-1' });
    const otherUnit = await admin
      .post(`/api/v1/organizations/${organizationId}/buildings/${secondBuilding.body.id}/units`)
      .send({ label: 'B-1' });

    return {
      admin,
      organizationId,
      propertyId: property.body.id as string,
      unitId: unit.body.id as string,
      otherUnitId: otherUnit.body.id as string,
    };
  }

  it('creates an asset on a unit and returns it in the picker list', async () => {
    const f = await fixture();

    const created = await f.admin.post(`/api/v1/organizations/${f.organizationId}/assets`).send({
      propertyId: f.propertyId,
      unitId: f.unitId,
      category: 'HVAC',
      name: 'Split unit 12k',
      serial: 'SN-1',
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('active');
    expect(created.body.unitId).toBe(f.unitId);

    const picker = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/assets?unitId=${f.unitId}&status=active`,
    );
    expect(picker.status).toBe(200);
    expect(picker.body.data).toHaveLength(1);
  });

  it('refuses an asset whose unit belongs to a different property', async () => {
    const f = await fixture();

    const otherProperty = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/properties`)
      .send({ name: 'Other Tower', code: 'AT-2' });

    // `unitId` is a real unit in this tenant, but not in `propertyId`. No
    // composite foreign key can catch this, so the service has to — and the
    // failure has to name the field the caller got wrong.
    const refused = await f.admin.post(`/api/v1/organizations/${f.organizationId}/assets`).send({
      propertyId: otherProperty.body.id,
      unitId: f.unitId,
      category: 'HVAC',
      name: 'Mismatched',
    });

    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('VALIDATION_ERROR');
    expect(refused.body.error.details[0].path).toBe('unitId');
  });

  it('answers 404 for a unit that belongs to another tenant', async () => {
    const f = await fixture();

    const stranger = await flow.signIn('assets-stranger@example.test');
    const strangerOrg = await flow.createTenant(stranger, 'assets-other');
    const strangerProperty = await stranger
      .post(`/api/v1/organizations/${strangerOrg}/properties`)
      .send({ name: 'Their Tower', code: 'OT-1' });

    const refused = await f.admin.post(`/api/v1/organizations/${f.organizationId}/assets`).send({
      propertyId: strangerProperty.body.id,
      category: 'HVAC',
      name: 'Sneaky',
    });

    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('NOT_FOUND');
  });

  it('retires an asset out of the picker but keeps it on history', async () => {
    const f = await fixture();
    const created = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, unitId: f.unitId, category: 'HVAC', name: 'Split' });

    const retired = await f.admin.post(
      `/api/v1/organizations/${f.organizationId}/assets/${created.body.id}/retire`,
    );
    expect(retired.status).toBe(200);
    expect(retired.body.status).toBe('retired');

    // The picker: absent.
    const picker = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/assets?status=active`,
    );
    expect(picker.body.data).toHaveLength(0);

    // Everywhere else: present, still attached to its unit.
    const all = await f.admin.get(`/api/v1/organizations/${f.organizationId}/assets`);
    expect(all.body.data).toHaveLength(1);

    const unit = await f.admin.get(`/api/v1/organizations/${f.organizationId}/units/${f.unitId}`);
    expect(unit.body.assets).toHaveLength(1);
    expect(unit.body.assets[0].status).toBe('retired');
  });

  it('rejects a stale retire instead of silently succeeding twice', async () => {
    const f = await fixture();
    const created = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, category: 'Elevator', name: 'Lift 1' });

    const first = await f.admin.post(
      `/api/v1/organizations/${f.organizationId}/assets/${created.body.id}/retire`,
    );
    expect(first.status).toBe(200);

    const second = await f.admin.post(
      `/api/v1/organizations/${f.organizationId}/assets/${created.body.id}/retire`,
    );
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('ILLEGAL_TRANSITION');
  });

  it("lists the requests filed against the asset, newest first, and nobody else's", async () => {
    const f = await fixture();
    const lift = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, category: 'Elevator', name: 'Lift 1' });
    const pump = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, unitId: f.unitId, category: 'Plumbing', name: 'Pump' });

    // Filed by a resident, through the real create route: the history is built from
    // rows the request module wrote, not from rows this test inserted by hand.
    const { agent: resident } = await flow.addResident(
      f.admin,
      f.organizationId,
      'assets-resident@example.test',
    );
    const file = (assetId: string, title: string, description: string) =>
      resident
        .post(`/api/v1/organizations/${f.organizationId}/maintenance-requests`)
        .send({ propertyId: f.propertyId, unitId: f.unitId, assetId, title, description });

    const older = await file(
      lift.body.id,
      'Lift stuck between floors',
      'Stopped on the third floor with two people inside.',
    );
    expect(older.status).toBe(201);

    const newer = await file(lift.body.id, 'Lift door squeaks', 'Loud squeal on the way up.');
    expect(newer.status).toBe(201);

    // A job on the pump shares the property, the tenant, the unit, and the
    // requester. Only the asset id separates them, which is the filter under test.
    expect((await file(pump.body.id, 'Pump leaking', 'Water under the pump housing.')).status).toBe(
      201,
    );

    const detail = await f.admin.get(
      `/api/v1/organizations/${f.organizationId}/assets/${lift.body.id}`,
    );

    expect(detail.status).toBe(200);
    expect(detail.body.asset.id).toBe(lift.body.id);
    expect(detail.body.history.map((entry: { title: string }) => entry.title)).toEqual([
      'Lift door squeaks',
      'Lift stuck between floors',
    ]);
    expect(detail.body.history[0]).toMatchObject({
      requestId: newer.body.request.id,
      status: 'pending',
    });
  });

  it('rejects a duplicate serial with the field named', async () => {
    const f = await fixture();
    await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, category: 'HVAC', name: 'One', serial: 'DUP-SN' });

    const duplicate = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, category: 'HVAC', name: 'Two', serial: 'DUP-SN' });

    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.details[0].path).toBe('serial');
  });

  it('hides a soft-deleted asset from every list', async () => {
    const f = await fixture();
    const created = await f.admin
      .post(`/api/v1/organizations/${f.organizationId}/assets`)
      .send({ propertyId: f.propertyId, unitId: f.unitId, category: 'HVAC', name: 'Gone' });

    const removed = await f.admin.delete(
      `/api/v1/organizations/${f.organizationId}/assets/${created.body.id}`,
    );
    expect(removed.status).toBe(204);

    const all = await f.admin.get(`/api/v1/organizations/${f.organizationId}/assets`);
    expect(all.body.data).toHaveLength(0);

    // The row is still there — deleted, not gone — which is what lets a request
    // filed against it keep resolving.
    const [row] = await tdb.db.select().from(assets).where(eq(assets.id, created.body.id));
    expect(row?.deletedAt).not.toBeNull();
  });
});
