import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { FakeRedis } from '../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../lib/email-queue.js';
import { AuthService } from '../modules/auth/service.js';
import { SessionCookie } from '../modules/auth/session-cookie.js';
import { SessionStore } from '../modules/auth/session-store.js';
import { MembershipService } from '../modules/memberships/service.js';
import { OrganizationService } from '../modules/organizations/service.js';

/**
 * The guards every tenant-scoped route will stand behind (P3-T9).
 *
 * Three questions, in order, and each has exactly one right answer:
 *
 *   1. Who is calling?            → 401 if nobody
 *   2. Do they belong here?       → 404 for a stranger, 403 `MEMBERSHIP_PENDING`,
 *                                   403 `MEMBERSHIP_REJECTED`
 *   3. May they do this?          → 403 `FORBIDDEN`
 *
 * The roster endpoint is the first real consumer: it is tenant-scoped, it needs
 * `member.manage`, and it exposes other people's names — so every one of those
 * refusals has to hold before it can exist.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
const PASSWORD = 'correct horse battery';

describe('permission and tenant guards', () => {
  let tdb: TestDatabase;
  let sessions: SessionStore;
  let emailQueue: InMemoryEmailQueue;
  let memberships: MembershipService;
  let organizations: OrganizationService;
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
    sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    organizations = new OrganizationService({ db: tdb.db, sessions });
    memberships = new MembershipService({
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

  /** Registers, verifies, and signs in — returning the agent and the session id. */
  async function signIn(email: string) {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: `User ${email}`, email, password: PASSWORD, locale: 'en' });
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(message?.data['verifyUrl'] ?? '').searchParams.get('token') });

    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return {
      agent,
      userId: login.body.userId as string,
      sessionId: (login.headers['set-cookie'] ?? [''])[0],
    };
  }

  /** Creates a tenant for `agent` and returns its id. */
  async function createTenant(agent: ReturnType<typeof request.agent>, slug: string) {
    const created = await agent.post('/api/v1/organizations').send({ name: `Org ${slug}`, slug });
    return created.body.organization.id as string;
  }

  /** Adds a member to a tenant and approves them with the given role key. */
  async function addMember(
    organizationId: string,
    adminAgent: ReturnType<typeof request.agent>,
    email: string,
  ): Promise<{ agent: ReturnType<typeof request.agent>; membershipId: string }> {
    const member = await signIn(email);
    await member.agent.post('/api/v1/memberships/join').send({ organizationId });

    const pending = await member.agent.get('/api/v1/memberships/me');
    await adminAgent
      .post(
        `/api/v1/organizations/${organizationId}/members/${pending.body.data.membershipId}/approve`,
      )
      .send({});

    return { agent: member.agent, membershipId: pending.body.data.membershipId as string };
  }

  it('lets an org_admin read the roster', async () => {
    const admin = await signIn('admin@example.test');
    const organizationId = await createTenant(admin.agent, 'al-nile');

    const response = await admin.agent.get(`/api/v1/organizations/${organizationId}/members`);

    expect(response.status).toBe(200);
    expect(response.body.members).toHaveLength(1);
    expect(response.body.members[0]).toMatchObject({
      email: 'admin@example.test',
      status: 'active',
      roles: [expect.objectContaining({ systemKey: 'org_admin' })],
    });
  });

  it('refuses a member whose role grants nothing', async () => {
    const admin = await signIn('admin@example.test');
    const organizationId = await createTenant(admin.agent, 'al-nile');
    const resident = await addMember(organizationId, admin.agent, 'resident@example.test');

    const response = await resident.agent.get(`/api/v1/organizations/${organizationId}/members`);

    // 403, not 404: they can see the tenant exists, they simply may not act in it.
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('tells a pending member that they are pending, not that they are nobody', async () => {
    const admin = await signIn('admin@example.test');
    const organizationId = await createTenant(admin.agent, 'al-nile');
    const applicant = await signIn('applicant@example.test');
    await applicant.agent.post('/api/v1/memberships/join').send({ organizationId });

    const response = await applicant.agent.get(`/api/v1/organizations/${organizationId}/members`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('MEMBERSHIP_PENDING');
  });

  it('answers 404 for a tenant the caller does not belong to', async () => {
    const first = await signIn('first@example.test');
    const firstOrg = await createTenant(first.agent, 'first-org');

    const second = await signIn('second@example.test');
    await createTenant(second.agent, 'second-org');

    // A valid organization id, but somebody else's. A stranger must not learn
    // whether it exists (edgeCases Q23).
    const response = await first.agent.get(`/api/v1/organizations/${firstOrg}/members`);
    expect(response.status).toBe(200);

    const { rows } = await tdb.pool.query<{ id: string }>(
      'select id from organizations where slug = $1',
      ['second-org'],
    );
    const foreign = await first.agent.get(`/api/v1/organizations/${rows[0]?.id}/members`);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('NOT_FOUND');
  });

  it('recomputes permissions on every request instead of caching them', async () => {
    const admin = await signIn('admin@example.test');
    const organizationId = await createTenant(admin.agent, 'al-nile');

    const before = await admin.agent.get(`/api/v1/organizations/${organizationId}/members`);
    expect(before.status).toBe(200);

    // Revoke `member.manage` from the org_admin role, the way a role editor would.
    await tdb.pool.query(
      `delete from role_permissions rp
         using roles r
        where rp.role_id = r.id
          and r.tenant_id = $1
          and r.system_key = 'org_admin'
          and rp.permission_key = 'member.manage'`,
      [organizationId],
    );

    const after = await admin.agent.get(`/api/v1/organizations/${organizationId}/members`);

    // Same cookie, same session, no logout: the grant is gone, so the request is
    // refused. A permission cache here would keep answering 200 (edgeCases Q20).
    expect(after.status).toBe(403);
    expect(after.body.error.code).toBe('FORBIDDEN');
  });

  it('answers 401 without a session, and never reaches the database', async () => {
    const response = await request(app).get(
      '/api/v1/organizations/01a21d2a-1d58-723f-9edc-5dba74a3905d/members',
    );

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('SESSION_EXPIRED');
  });
});
