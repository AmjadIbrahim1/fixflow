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

import { InvitationService } from './service.js';

/**
 * Invitations over real HTTP (P10-T2).
 *
 * The service suite proves the rules; this proves the contract a browser and an
 * email client see: which status codes, which bodies, and that the public pair
 * works with no session at all.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('invitation routes', () => {
  const PASSWORD = 'correct horse battery';

  let tdb: TestDatabase;
  let sessions: SessionStore;
  let emailQueue: InMemoryEmailQueue;
  let auth: AuthService;
  let organizations: OrganizationService;
  let members: MembershipService;
  let invitations: InvitationService;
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
    invitations = new InvitationService({
      db: tdb.db,
      members,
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
        invitations,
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

  /** Registers, verifies, signs in, and creates a tenant — returning both. */
  async function adminWithOrganization(): Promise<{
    agent: ReturnType<typeof request.agent>;
    organizationId: string;
  }> {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Admin', email: 'admin@example.test', password: PASSWORD, locale: 'en' });
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(message?.data['verifyUrl'] ?? '').searchParams.get('token') });

    const agent = request.agent(app);
    await agent
      .post('/api/v1/auth/login')
      .send({ email: 'admin@example.test', password: PASSWORD });
    const created = await agent
      .post('/api/v1/organizations')
      .send({ name: 'Al Nile Tower', slug: 'al-nile-tower' });

    return { agent, organizationId: created.body.organization.id };
  }

  it('refuses the invitation list without a session', async () => {
    const response = await request(app).get(
      '/api/v1/organizations/01a21d2a-1d58-723f-9edc-5dba74a3905d/invitations',
    );

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('SESSION_EXPIRED');
  });

  it('invites over HTTP, previews and accepts the link without a session', async () => {
    const { agent, organizationId } = await adminWithOrganization();

    const created = await agent
      .post(`/api/v1/organizations/${organizationId}/invitations`)
      .send({ email: 'newtech@example.test' });

    expect(created.status).toBe(201);
    expect(created.body.invitation).toMatchObject({
      email: 'newtech@example.test',
      role: { systemKey: 'resident' },
    });

    const mail = emailQueue.ofTemplate('invitation').at(-1);
    const token = new URL(mail?.data['actionUrl'] ?? '').searchParams.get('token') ?? '';

    // No cookie, no tenant: the token is the authority.
    const preview = await request(app).post('/api/v1/invitations/preview').send({ token });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      email: 'newtech@example.test',
      hasAccount: false,
      organization: { slug: 'al-nile-tower' },
    });

    const accepted = await request(app)
      .post('/api/v1/invitations/accept')
      .send({ token, name: 'New Tech', password: PASSWORD });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      hasAccount: false,
      organization: { slug: 'al-nile-tower' },
    });

    // Replay is refused as a used link, not as a malformed request.
    const replay = await request(app).post('/api/v1/invitations/accept').send({ token });
    expect(replay.status).toBe(410);
    expect(replay.body.error.code).toBe('TOKEN_USED');
  });

  it('refuses an invitation to an address that belongs to another organization', async () => {
    const { agent, organizationId } = await adminWithOrganization();

    // A second tenant, owned by a different person.
    await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Other', email: 'other@example.test', password: PASSWORD, locale: 'en' });
    const [message] = emailQueue.ofTemplate('verify-email').slice(-1);
    await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: new URL(message?.data['verifyUrl'] ?? '').searchParams.get('token') });
    const other = request.agent(app);
    await other
      .post('/api/v1/auth/login')
      .send({ email: 'other@example.test', password: PASSWORD });
    await other.post('/api/v1/organizations').send({ name: 'Second Org', slug: 'second-org' });

    const response = await agent
      .post(`/api/v1/organizations/${organizationId}/invitations`)
      .send({ email: 'other@example.test' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('SINGLE_MEMBERSHIP');
  });
});
