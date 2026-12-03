import { organizationDirectory, organizationMembers } from '@fixflow/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionStore } from '../auth/session-store.js';
import { OrganizationService } from '../organizations/service.js';

import { MembershipService } from './service.js';

/**
 * The tenant spine (P3-T8): creating an organization, finding one, asking to
 * join, being approved, and being removed.
 *
 * Everything here is decided by SQL that the product actually deploys: the
 * single-live-membership rule lives in the service, but the status CHECK, the
 * composite foreign keys, and row-level security decide whether a row can exist
 * at all. A fake repository would let all of them be wrong.
 */
describe('organizations and memberships', () => {
  const PASSWORD = 'correct horse battery';

  let tdb: TestDatabase;
  let sessions: SessionStore;
  let emailQueue: InMemoryEmailQueue;
  let auth: AuthService;
  let organizations: OrganizationService;
  let members: MembershipService;
  let clock: Date;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    clock = new Date('2026-11-27T09:00:00.000Z');
    emailQueue = new InMemoryEmailQueue();
    sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600, now: () => clock });

    auth = new AuthService({
      db: tdb.db,
      emailQueue,
      sessions,
      webBaseUrl: 'https://app.fixflow.test',
      now: () => clock,
    });
    organizations = new OrganizationService({ db: tdb.db, sessions });
    members = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: 'https://app.fixflow.test',
      now: () => clock,
    });
  });

  /** A verified user with a live session, created through the real auth flow. */
  async function newUser(email: string): Promise<{ userId: string; sessionId: string }> {
    const { userId } = await auth.register({
      name: `User ${email}`,
      email,
      password: PASSWORD,
      locale: 'en',
    });
    const messages = emailQueue.ofTemplate('verify-email');
    const token = new URL(
      messages[messages.length - 1]?.data['verifyUrl'] ?? 'https://invalid.test',
    ).searchParams.get('token');
    await auth.verifyEmail({ token: token ?? '' });
    const session = await sessions.create({ userId });
    return { userId, sessionId: session.id };
  }

  async function newOrganization(
    sessionId: string,
    name = 'Al Nile Tower',
    slug = 'al-nile-tower',
  ) {
    return organizations.create(sessionId, { name, slug });
  }

  it('creates the tenant, its directory entry, its system roles, and its first admin', async () => {
    const admin = await newUser('admin@example.test');

    const created = await newOrganization(admin.sessionId);

    expect(created.organization).toMatchObject({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    const directory = await tdb.db.select().from(organizationDirectory);
    expect(directory).toHaveLength(1);
    expect(directory[0]?.name).toBe('Al Nile Tower');

    // The membership is active immediately: whoever creates the tenant
    // administers it, otherwise nobody could ever approve the first member.
    const [membership] = await tdb.db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.id, created.membershipId));
    expect(membership).toMatchObject({ status: 'active', userId: admin.userId });
    expect(membership?.joinedAt).not.toBeNull();

    // Six system roles, and the creator holds org_admin with every permission.
    const { rows: roleRows } = await tdb.pool.query<{ system_key: string }>(
      'select system_key from roles where tenant_id = $1 order by system_key',
      [created.organization.id],
    );
    expect(roleRows.map((row) => row.system_key).sort()).toEqual([
      'employee',
      'manager',
      'org_admin',
      'resident',
      'technician',
      'vendor',
    ]);

    const { rows: grantRows } = await tdb.pool.query<{ n: string }>(
      `select count(*)::text as n
         from role_permissions rp
         join roles r on r.id = rp.role_id
        where r.tenant_id = $1 and r.system_key = 'org_admin'`,
      [created.organization.id],
    );
    expect(Number(grantRows[0]?.n)).toBe(20);

    const context = await members.context(admin.sessionId);
    expect(context.tenantId).toBe(created.organization.id);
    expect(context.permissions.has('member.manage')).toBe(true);
    expect(context.permissions.has('organization.manage')).toBe(true);
    expect(context.permissions.size).toBe(20);
  });

  it('refuses a second organization while the user already belongs to one', async () => {
    const admin = await newUser('admin@example.test');
    await newOrganization(admin.sessionId);

    await expect(
      newOrganization(admin.sessionId, 'Second Org', 'second-org'),
    ).rejects.toMatchObject({ code: 'SINGLE_MEMBERSHIP' });
  });

  it('refuses a slug that is already taken', async () => {
    const first = await newUser('first@example.test');
    const second = await newUser('second@example.test');
    await newOrganization(first.sessionId);

    // `SLUG_TAKEN` rather than a bare `CONFLICT` since P10-T3: the answer names the
    // field the operator has to change, and it is the same code a retired handle
    // produces.
    await expect(
      newOrganization(second.sessionId, 'Another', 'al-nile-tower'),
    ).rejects.toMatchObject({ code: 'SLUG_TAKEN' });
  });

  it('finds an organization by part of its name, case-insensitively', async () => {
    const first = await newUser('first@example.test');
    const second = await newUser('second@example.test');
    await newOrganization(first.sessionId, 'Al Nile Tower', 'al-nile-tower');
    await newOrganization(second.sessionId, 'Giza Offices', 'giza-offices');

    const found = await organizations.search({ q: 'NILE' });

    expect(found.results).toEqual([
      { id: expect.any(String), name: 'Al Nile Tower', slug: 'al-nile-tower' },
    ]);
  });

  it('lets a resident ask to join and emails the tenant’s managers', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const resident = await newUser('resident@example.test');

    await members.join(resident.sessionId, { organizationId: created.organization.id });

    const [membership] = await tdb.db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, resident.userId));
    expect(membership).toMatchObject({ status: 'pending', tenantId: created.organization.id });
    expect(membership?.joinedAt).toBeNull();

    const requests = emailQueue.ofTemplate('join-request');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.to).toBe('admin@example.test');
    expect(requests[0]?.data['detail']).toContain('resident@example.test');
  });

  it('refuses a second membership while one is pending', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const resident = await newUser('resident@example.test');
    await members.join(resident.sessionId, { organizationId: created.organization.id });

    await expect(
      members.join(resident.sessionId, { organizationId: created.organization.id }),
    ).rejects.toMatchObject({ code: 'SINGLE_MEMBERSHIP' });
  });

  it('approves a pending request with the resident role and tells the requester', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const resident = await newUser('resident@example.test');
    await members.join(resident.sessionId, { organizationId: created.organization.id });

    const before = await members.me(resident.sessionId);
    expect(before.data?.status).toBe('pending');

    const result = await members.approve(
      admin.sessionId,
      created.organization.id,
      before.data!.membershipId,
      {},
    );

    expect(result).toEqual({ status: 'active' });

    const after = await members.me(resident.sessionId);
    expect(after.data?.status).toBe('active');
    expect(after.data?.organization.id).toBe(created.organization.id);
    expect(after.data?.roles.map((role) => role.systemKey)).toEqual(['resident']);
    expect(after.data?.joinedAt).not.toBeNull();

    const approved = emailQueue.ofTemplate('join-approved');
    expect(approved).toHaveLength(1);
    expect(approved[0]?.to).toBe('resident@example.test');
  });

  it('refuses approval from a member who is still pending', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const resident = await newUser('resident@example.test');
    await members.join(resident.sessionId, { organizationId: created.organization.id });
    const pending = await members.me(resident.sessionId);

    // A pending member cannot act at all, and the refusal names their own state
    // rather than the target's: the target must stay undiscoverable.
    await expect(
      members.approve(resident.sessionId, created.organization.id, pending.data!.membershipId, {}),
    ).rejects.toMatchObject({ code: 'MEMBERSHIP_PENDING' });
  });

  it('refuses approval from a member whose roles grant nothing', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    const colleague = await newUser('colleague@example.test');
    await members.join(colleague.sessionId, { organizationId: created.organization.id });
    const colleagueRequest = await members.me(colleague.sessionId);
    await members.approve(
      admin.sessionId,
      created.organization.id,
      colleagueRequest.data!.membershipId,
      {},
    );

    const guest = await newUser('guest@example.test');
    await members.join(guest.sessionId, { organizationId: created.organization.id });
    const guestRequest = await members.me(guest.sessionId);

    // The resident role ships with no grants, so an approved colleague is a
    // member without `member.manage`: a 403, not a 404 — they can see the tenant.
    await expect(
      members.approve(
        colleague.sessionId,
        created.organization.id,
        guestRequest.data!.membershipId,
        {},
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects a pending request, keeps the row, and tells the requester', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const resident = await newUser('resident@example.test');
    await members.join(resident.sessionId, { organizationId: created.organization.id });
    const pending = await members.me(resident.sessionId);

    const result = await members.reject(
      admin.sessionId,
      created.organization.id,
      pending.data!.membershipId,
    );

    expect(result).toEqual({ status: 'suspended' });

    // The row stays: a decision is history, and a new request flips it back to
    // pending instead of colliding with the (tenant, user) unique constraint.
    const after = await members.me(resident.sessionId);
    expect(after.data?.status).toBe('suspended');

    const rejected = emailQueue.ofTemplate('join-rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.to).toBe('resident@example.test');
  });

  it('refuses to remove the last organization admin', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    await expect(
      members.remove(admin.sessionId, created.organization.id, created.membershipId),
    ).rejects.toMatchObject({ code: 'LAST_ADMIN' });
  });

  it('removes a member, keeps the row, and kills their sessions immediately', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);
    const resident = await newUser('resident@example.test');
    await members.join(resident.sessionId, { organizationId: created.organization.id });
    const pending = await members.me(resident.sessionId);
    await members.approve(admin.sessionId, created.organization.id, pending.data!.membershipId, {});

    await members.remove(admin.sessionId, created.organization.id, pending.data!.membershipId);

    // Suspended, not deleted: future work orders must still resolve to a person
    // (edgeCases Q15), and the row is what makes "former member" possible.
    const [row] = await tdb.db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.id, pending.data!.membershipId));
    expect(row?.status).toBe('suspended');

    // The cookie they are holding is worthless on the next request.
    await expect(sessions.read(resident.sessionId)).resolves.toBeNull();
  });

  it('resolves the active tenant on login, and refuses to switch it', async () => {
    const admin = await newUser('admin@example.test');
    const created = await newOrganization(admin.sessionId);

    const login = await auth.login({ email: 'admin@example.test', password: PASSWORD });
    expect(login.activeTenantId).toBe(created.organization.id);

    // With one membership by rule, a switch can only be a no-op or a refusal. A
    // silent success would let a client believe it had changed tenant.
    await expect(
      auth.switchTenant(login.sessionId, {
        organizationId: '01a21d2a-1d58-723f-9edc-5dba74a3905d',
      }),
    ).rejects.toMatchObject({ code: 'SINGLE_MEMBERSHIP' });
    await expect(
      auth.switchTenant(login.sessionId, { organizationId: created.organization.id }),
    ).resolves.toEqual({ activeTenantId: created.organization.id });
  });
});
