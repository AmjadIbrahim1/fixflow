import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp } from '../../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';

import { AuthService } from './service.js';
import { SessionCookie } from './session-cookie.js';
import { SessionStore } from './session-store.js';

/**
 * The auth routes over real HTTP (P3-T5, P3-T6).
 *
 * These tests exist for the layer the service tests cannot see: body
 * validation, status codes, and the error envelope the web client parses. A
 * handler that returns the right result wrapped in the wrong shape is a bug the
 * service suite would happily pass.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

describe('auth routes', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let sessions: SessionStore;
  let cookie: SessionCookie;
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
    cookie = new SessionCookie({
      name: 'ff_session',
      secret: 'test-session-secret-at-least-32-characters',
      secure: false,
      maxAgeSeconds: 3_600,
    });
    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({
          db: tdb.db,
          emailQueue,
          sessions,
          webBaseUrl: APP_ORIGIN,
        }),
        sessionCookie: cookie,
      },
      enableDocs: false,
    });
  });

  const registration = {
    name: 'هدى',
    email: 'huda@example.test',
    password: 'correct horse battery',
    locale: 'en' as const,
  };

  it('registers and answers 201 with the created user id', async () => {
    const response = await request(app).post('/api/v1/auth/register').send(registration);

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      userId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      requiresEmailVerification: true,
    });
    expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);
  });

  it('rejects a short password with 400 and a field-level message', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...registration, password: 'short' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toEqual([
      expect.objectContaining({ path: 'password', message: expect.stringContaining('10') }),
    ]);
  });

  it('rejects unknown fields instead of ignoring them', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...registration, isAdmin: true });

    // Silently dropping `isAdmin` would hide a client that believes it granted
    // itself a role; strict bodies turn that into a loud 400.
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a malformed email with 400', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...registration, email: 'not-an-email' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('answers 409 for a duplicate email', async () => {
    await request(app).post('/api/v1/auth/register').send(registration);

    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...registration, email: 'HUDA@example.test' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('answers 422 for a password that passes the schema but is weak', async () => {
    const response = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...registration, password: 'password1234' });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('WEAK_PASSWORD');
  });

  it('verifies an email over HTTP and answers 410 on the second attempt', async () => {
    await request(app).post('/api/v1/auth/register').send(registration);
    const token = new URL(
      emailQueue.ofTemplate('verify-email')[0]?.data['verifyUrl'] ?? '',
    ).searchParams.get('token');

    const first = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ verified: true });

    const second = await request(app).post('/api/v1/auth/verify-email').send({ token });
    expect(second.status).toBe(410);
    expect(second.body.error.code).toBe('TOKEN_USED');
  });

  it('answers 400 for a token that is not a token', async () => {
    const response = await request(app).post('/api/v1/auth/verify-email').send({ token: 'nope' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('accepts a resend for an unknown address without revealing that it is unknown', async () => {
    const response = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'stranger@example.test' });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ accepted: true });
    expect(emailQueue.sent).toHaveLength(0);
  });

  it('says the auth module is not configured rather than pretending the route is missing', async () => {
    const bare = createTestApp({ enableDocs: false });

    const response = await request(bare).post('/api/v1/auth/register').send(registration);

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
    expect(response.body.error.message).toContain('auth');
  });

  describe('login', () => {
    /** Registers, verifies, and logs in — returning an agent that keeps cookies. */
    async function signedInAgent() {
      await request(app).post('/api/v1/auth/register').send(registration);
      const verifyUrl = emailQueue.ofTemplate('verify-email')[0]?.data['verifyUrl'] ?? '';
      await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: new URL(verifyUrl).searchParams.get('token') });

      const agent = request.agent(app);
      const login = await agent
        .post('/api/v1/auth/login')
        .send({ email: registration.email, password: registration.password });
      return { agent, login };
    }

    it('answers 200, sets an HttpOnly cookie, and identifies the user', async () => {
      const { agent, login } = await signedInAgent();

      expect(login.status).toBe(200);
      expect(login.body).toEqual({
        userId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        activeTenantId: null,
      });

      const setCookie = login.headers['set-cookie'];
      expect(setCookie).toBeDefined();
      if (!setCookie) throw new Error('expected a Set-Cookie header');
      const [sessionCookie] = setCookie;
      expect(sessionCookie).toContain('ff_session=');
      // The three attributes that make the cookie unusable from script and
      // unforgeable from another site.
      expect(sessionCookie).toContain('HttpOnly');
      expect(sessionCookie).toContain('SameSite=Lax');
      expect(sessionCookie).toContain('Path=/');
      // Not over plain-HTTP localhost: a `Secure` cookie would be dropped.
      expect(sessionCookie).not.toContain('Secure');

      const me = await agent.get('/api/v1/auth/me');
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ email: registration.email, activeTenantId: null });
      expect(me.body.emailVerifiedAt).toEqual(expect.any(String));
    });

    it('answers 401 for a wrong password and sets no cookie', async () => {
      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: registration.email, password: 'the wrong password' });

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('INVALID_CREDENTIALS');
      // A cookie here would be a session the user never earned.
      expect(response.headers['set-cookie']).toBeUndefined();
    });

    it('answers 403 EMAIL_NOT_VERIFIED for an address that was never confirmed', async () => {
      await request(app).post('/api/v1/auth/register').send(registration);

      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: registration.email, password: registration.password });

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('EMAIL_NOT_VERIFIED');
      expect(response.headers['set-cookie']).toBeUndefined();
      // The link is re-sent so the person is not stuck at a dead end.
      expect(emailQueue.ofTemplate('verify-email')).toHaveLength(2);
    });

    it('rejects a missing password with 400 before touching the database', async () => {
      const response = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: registration.email });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('session lifecycle', () => {
    async function login() {
      await request(app).post('/api/v1/auth/register').send(registration);
      const verifyUrl = emailQueue.ofTemplate('verify-email')[0]?.data['verifyUrl'] ?? '';
      await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: new URL(verifyUrl).searchParams.get('token') });

      const agent = request.agent(app);
      await agent
        .post('/api/v1/auth/login')
        .send({ email: registration.email, password: registration.password });
      return agent;
    }

    it('answers 401 for /me without a cookie', async () => {
      const response = await request(app).get('/api/v1/auth/me');

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('SESSION_EXPIRED');
    });

    it('answers 401 for a cookie whose signature was tampered with', async () => {
      const agent = await login();
      const response = await request(app)
        .get('/api/v1/auth/me')
        .set('Cookie', 'ff_session=forged-session-id.forged-signature');

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('SESSION_EXPIRED');
      // The real session is untouched by the forged attempt.
      expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    });

    it('logs out with 204, clears the cookie, and is idempotent', async () => {
      const agent = await login();

      const first = await agent.post('/api/v1/auth/logout');
      expect(first.status).toBe(204);
      const cleared = first.headers['set-cookie']?.[0] ?? '';
      expect(cleared).toContain('ff_session=');
      // An expired, empty cookie is what actually removes it from the browser.
      expect(cleared).toContain('Expires=Thu, 01 Jan 1970');
      expect(cleared).toContain('HttpOnly');

      const second = await request(app).post('/api/v1/auth/logout');
      expect(second.status).toBe(204);

      const me = await request(app)
        .get('/api/v1/auth/me')
        .set('Cookie', cleared.split(';')[0] ?? '');
      expect(me.status).toBe(401);
    });

    it('refuses a state-changing request from a foreign origin', async () => {
      const agent = await login();

      const response = await agent
        .post('/api/v1/auth/logout')
        .set('Origin', 'https://evil.example.test');

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('CSRF_ORIGIN_REJECTED');
      // The session survives: the request was refused, not executed.
      expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    });

    it('allows a state-changing request from an allowed origin', async () => {
      const agent = await login();

      const response = await agent
        .post('/api/v1/auth/logout')
        .set('Origin', 'https://app.fixflow.test');

      expect(response.status).toBe(204);
    });

    it('allows a request with no origin header at all', async () => {
      const agent = await login();

      // Non-browser clients send no Origin; they cannot be tricked into carrying
      // an attacker's cookie, so they are not the threat this guard addresses.
      const response = await agent.post('/api/v1/auth/logout');

      expect(response.status).toBe(204);
    });

    it('leaves safe methods alone even from a foreign origin', async () => {
      const response = await request(app)
        .get('/health/live')
        .set('Origin', 'https://evil.example.test');

      expect(response.status).toBe(200);
    });
  });

  describe('password reset and email change', () => {
    /** A verified account, signed in, with its cookie-carrying agent. */
    async function verifiedAgent(email = registration.email) {
      await request(app)
        .post('/api/v1/auth/register')
        .send({ ...registration, email });
      const [verifyMessage] = emailQueue.ofTemplate('verify-email');
      await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: new URL(verifyMessage?.data['verifyUrl'] ?? '').searchParams.get('token') });

      const agent = request.agent(app);
      await agent.post('/api/v1/auth/login').send({ email, password: registration.password });
      return agent;
    }

    function lastResetToken(): string | null {
      const messages = emailQueue.ofTemplate('password-reset');
      const message = messages[messages.length - 1];
      return new URL(message?.data['resetUrl'] ?? 'https://invalid.test').searchParams.get('token');
    }

    it('answers 202 for a forgotten password without revealing whether the account exists', async () => {
      const response = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'stranger@example.test' });

      expect(response.status).toBe(202);
      expect(response.body).toEqual({ accepted: true });
      expect(emailQueue.sent).toHaveLength(0);
    });

    it('rejects a malformed forgot-password body with 400', async () => {
      const response = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'not-an-email' });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('answers 400 for an unknown reset token, in the error envelope', async () => {
      const response = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: 'a'.repeat(43), password: 'a brand new passphrase' });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('TOKEN_INVALID');
      expect(response.body.error.requestId).toEqual(expect.any(String));
    });

    it('resets the password and clears the session cookie of the browser that did it', async () => {
      const agent = await verifiedAgent();
      await request(app).post('/api/v1/auth/forgot-password').send({ email: registration.email });
      const token = lastResetToken();

      const response = await agent
        .post('/api/v1/auth/reset-password')
        .send({ token, password: 'an entirely new passphrase' });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ reset: true });

      // The session named by the cookie is gone, so the cookie must go too: leaving
      // it would have the browser present a dead session on every page load.
      const setCookie = response.headers['set-cookie'];
      expect(setCookie).toBeDefined();
      expect(String(setCookie)).toContain('ff_session=;');
      expect(String(setCookie)).toContain('Expires=Thu, 01 Jan 1970');

      // And the cookie really is dead, not just cleared in the browser.
      const me = await request(app).get('/api/v1/auth/me').set('Cookie', String(setCookie));
      expect(me.status).toBe(401);
    });

    it('answers 401 for a change-email request with no session', async () => {
      const response = await request(app)
        .post('/api/v1/auth/change-email')
        .send({ newEmail: 'new@example.test' });

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('SESSION_EXPIRED');
    });

    it('answers 400 for an unknown email-change confirmation token', async () => {
      const response = await request(app)
        .post('/api/v1/auth/change-email/confirm')
        .send({ token: 'b'.repeat(43) });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('TOKEN_INVALID');
    });
  });
});
