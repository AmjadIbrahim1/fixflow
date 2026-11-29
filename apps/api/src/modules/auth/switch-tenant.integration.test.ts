import { organizationMembers } from '@fixflow/db';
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

/**
 * The tenant switch over real HTTP (P3-T8, regression).
 *
 * `POST /auth/session/tenant` shipped broken and stayed broken: its contract
 * required a body field named `tenantId`, while the router-wide
 * `TENANT_IN_BODY` guard — mounted before every module — refuses any request
 * whose body carries that key. Every call answered `400 TENANT_IN_BODY`, and
 * nothing noticed, because the only coverage was at the service layer where the
 * HTTP middleware does not run.
 *
 * Two lessons are encoded here rather than in a comment on the old bug:
 *
 *  1. The switch is exercised **through the router**, so a future middleware that
 *     disagrees with a contract fails this test instead of shipping.
 *  2. The guard is asserted to still bite on the same router: proving a route
 *     works must not be done by weakening the rule that protects every other one.
 */
const APP_ORIGIN = 'https://app.fixflow.test';
const PASSWORD = 'correct horse battery';

describe('tenant switch route', () => {
  let tdb: TestDatabase;
  let app: ReturnType<typeof createTestApp>;
  let emailQueue: InMemoryEmailQueue;
  let sessions: SessionStore;
  let auth: AuthService;
  let organizations: OrganizationService;
  let members: MembershipService;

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
    auth = new AuthService({
      db: tdb.db,
      emailQueue,
      sessions,
      webBaseUrl: APP_ORIGIN,
    });
    organizations = new OrganizationService({ db: tdb.db, sessions });
    members = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth,
        organizations,
        memberships: members,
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

  /** A verified user with a cookie-carrying agent, created through the real flow. */
  async function signedIn(email: string) {
    const registers = request.agent(app);
    await registers.post('/api/v1/auth/register').send({
      name: `User ${email}`,
      email,
      password: PASSWORD,
      locale: 'en',
    });

    const messages = emailQueue.ofTemplate('verify-email');
    const verifyUrl = messages[messages.length - 1]?.data['verifyUrl'];
    if (typeof verifyUrl !== 'string') throw new Error('signedIn: no verification email');
    await registers
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(verifyUrl).searchParams.get('token') });

    const login = await registers.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    if (login.status !== 200) throw new Error(`signedIn(${email}): login ${login.status}`);

    return registers;
  }

  /**
   * The case that was impossible: a person approved *after* signing in.
   *
   * Their session was opened with `activeTenantId: null`, so every tenant route
   * refuses until the session catches up. That catch-up is the whole reason this
   * route exists, and it is the path the broken guard made unreachable.
   */
  it('lets an approved member catch their session up, through the router', async () => {
    const admin = await signedIn('admin@example.test');
    const created = await admin
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });
    expect(created.status).toBe(201);
    const organizationId = created.body.organization.id as string;

    // The resident signs in while their membership does not exist yet.
    const resident = await signedIn('resident@example.test');
    const joined = await resident.post('/api/v1/memberships/join').send({ organizationId });
    expect(joined.status).toBe(202);

    // Approving is what makes their live session stale.
    const roster = await admin.get(`/api/v1/organizations/${organizationId}/members`);
    const applicant = (roster.body.members as { membershipId: string; email: string }[]).find(
      (member) => member.email === 'resident@example.test',
    );
    if (!applicant) throw new Error('the applicant is missing from the roster');

    const approved = await admin
      .post(`/api/v1/organizations/${organizationId}/members/${applicant.membershipId}/approve`)
      .send({});
    expect(approved.status).toBe(200);

    // The route that used to answer 400 before it could even be parsed.
    const switched = await resident.post('/api/v1/auth/session/tenant').send({ organizationId });
    expect(switched.status).toBe(200);
    expect(switched.body).toEqual({ activeTenantId: organizationId });

    // And the session really carries it now: a tenant route the member could not
    // reach a moment ago answers with their own membership.
    const me = await resident.get('/api/v1/memberships/me');
    expect(me.status).toBe(200);
    expect(me.body.data.organization.id).toBe(organizationId);
    expect(me.body.data.status).toBe('active');

    // The store, not just the response: a 200 that changed nothing would satisfy
    // the assertions above on its own.
    const [row] = await tdb.db
      .select({ status: organizationMembers.status })
      .from(organizationMembers)
      .where(eq(organizationMembers.id, applicant.membershipId));
    expect(row?.status).toBe('active');
  });

  it('refuses a tenant it does not belong to, without confirming it exists', async () => {
    const admin = await signedIn('admin@example.test');
    const created = await admin
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    const stranger = await signedIn('stranger@example.test');
    const theirOwn = await stranger
      .post('/api/v1/organizations')
      .send({ name: 'Other Tower', slug: 'other-tower' });
    expect(theirOwn.status).toBe(201);

    // A refusal, not a silent success: a client that believes it switched would
    // act in the wrong tenant on its next request.
    const refused = await stranger
      .post('/api/v1/auth/session/tenant')
      .send({ organizationId: created.body.organization.id });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('SINGLE_MEMBERSHIP');
  });

  /**
   * The guard is still absolute.
   *
   * The fix renamed the field; it did not carve an exception into Global
   * Constraint 4. A client that sends `tenantId` — the spelling the guard exists
   * to catch — is still refused, on this router and every other.
   */
  it('still refuses a body that names its tenant as `tenantId`', async () => {
    const response = await request(app)
      .post('/api/v1/auth/session/tenant')
      .send({ tenantId: '01a21d2a-1d58-723f-9edc-5dba74a3905e' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('TENANT_IN_BODY');
    expect(response.body.error.details[0].path).toBe('tenantId');
  });
});
