import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { AuthService } from '../auth/service.js';
import { SessionCookie } from '../auth/session-cookie.js';
import { SessionStore } from '../auth/session-store.js';
import { OrganizationService } from '../organizations/service.js';

import { MembershipService } from './service.js';

/**
 * The tenant routes over real HTTP (P3-T8).
 *
 * The service suite proves the rules; this one proves the contract a browser
 * sees: which status codes, which bodies, which cookie changes, and that a
 * request with no session is refused before it reaches a query.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('organizations and memberships routes', () => {
  const PASSWORD = 'correct horse battery';

  let tdb: TestDatabase;
  let sessions: SessionStore;
  let emailQueue: InMemoryEmailQueue;
  let auth: AuthService;
  let organizations: OrganizationService;
  let members: MembershipService;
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
    members = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
    });
    auth = new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN });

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

  /** Registers, verifies, and signs in — returning an agent that keeps cookies. */
  async function signedInAgent(email: string): Promise<ReturnType<typeof request.agent>> {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: `User ${email}`, email, password: PASSWORD, locale: 'en' });
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(message?.data['verifyUrl'] ?? '').searchParams.get('token') });

    const agent = request.agent(app);
    await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return agent;
  }

  it('serves the directory search without a session', async () => {
    const admin = await signedInAgent('admin@example.test');
    await admin
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    const response = await request(app).get('/api/v1/organizations/search?q=nile');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      results: [{ id: expect.any(String), name: 'Al Nile Tower', slug: 'al-nile-tower' }],
    });
  });

  it('rejects a one-character search with a field-level error', async () => {
    const response = await request(app).get('/api/v1/organizations/search?q=n');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual([
      expect.objectContaining({ path: 'q', message: expect.stringContaining('2') }),
    ]);
  });

  it('refuses to create an organization without a session', async () => {
    const response = await request(app)
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('creates the tenant, re-issues the cookie, and reports the membership', async () => {
    const agent = await signedInAgent('admin@example.test');

    const created = await agent
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    expect(created.status).toBe(201);
    expect(created.body.organization).toMatchObject({ slug: 'al-nile-tower' });
    // Same session, new payload: the browser keeps its cookie.
    expect(String(created.headers['set-cookie'])).toContain('ff_session=');

    const me = await agent.get('/api/v1/memberships/me');
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({
      status: 'active',
      organization: { slug: 'al-nile-tower' },
    });
    expect(me.body.data.roles.map((role: { systemKey: string }) => role.systemKey)).toEqual([
      'org_admin',
    ]);
  });

  it('answers { data: null } for a signed-in user who belongs to nothing', async () => {
    const agent = await signedInAgent('lonely@example.test');

    const me = await agent.get('/api/v1/memberships/me');

    expect(me.status).toBe(200);
    expect(me.body).toEqual({ data: null });
  });

  it('refuses a membership read without a session', async () => {
    const response = await request(app).get('/api/v1/memberships/me');

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('answers 404 for a join request naming an organization that does not exist', async () => {
    const agent = await signedInAgent('resident@example.test');

    const response = await agent
      .post('/api/v1/memberships/join')
      .send({ organizationId: '01a21d2a-1d58-723f-9edc-5dba74a3905d' });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('answers 404 when a manager of one tenant reaches into another', async () => {
    const firstAdmin = await signedInAgent('first@example.test');
    const firstOrg = await firstAdmin
      .post('/api/v1/organizations')
      .send({ name: 'First Org', slug: 'first-org' });

    const secondAdmin = await signedInAgent('second@example.test');
    const secondOrg = await secondAdmin
      .post('/api/v1/organizations')
      .send({ name: 'Second Org', slug: 'second-org' });

    // The membership id is real, but it belongs to the second tenant. A manager
    // of the first must not learn whether it exists (edgeCases Q23).
    const response = await firstAdmin
      .post(
        `/api/v1/organizations/${firstOrg.body.organization.id}/members/${secondOrg.body.membershipId}/approve`,
      )
      .send({});

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('refuses to remove the last administrator, through HTTP', async () => {
    const agent = await signedInAgent('admin@example.test');
    const created = await agent
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    const response = await agent.delete(
      `/api/v1/organizations/${created.body.organization.id}/members/${created.body.membershipId}`,
    );

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('LAST_ADMIN');
  });
});
