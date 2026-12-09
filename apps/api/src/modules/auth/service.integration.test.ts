import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { RateLimiter } from '../../lib/rate-limiter.js';

import { AuthService, hashToken } from './service.js';
import { SessionStore } from './session-store.js';

/**
 * Registration, verification, and login against real SQL (P3-T5, P3-T6).
 *
 * Everything asserted here is decided by the database: the lower-cased unique
 * index that makes an email unique, the partial unique index that allows only
 * one live token per purpose, and the conditional update that makes a token
 * single-use. A fake repository would let all three be wrong. Sessions use the
 * in-memory Redis stand-in because their contract is about TTL, not SQL.
 */
describe('AuthService registration and verification', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let sessions: SessionStore;
  let auth: AuthService;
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
    sessions = new SessionStore(new FakeRedis(), {
      ttlSeconds: 3_600,
      now: () => clock,
    });
    auth = new AuthService({
      db: tdb.db,
      emailQueue,
      sessions,
      webBaseUrl: 'https://app.fixflow.test',
      now: () => clock,
    });
  });

  function tokenFromLastEmail(): string {
    const [message] = emailQueue.ofTemplate('verify-email');
    const url = message?.data['verifyUrl'] ?? '';
    const token = new URL(url).searchParams.get('token');
    if (!token) throw new Error('no verification token in the queued email');
    return token;
  }

  it('creates an unverified user and queues exactly one verification email', async () => {
    const result = await auth.register({
      name: 'منى عبد الرحمن',
      email: 'Mona@Example.test',
      password: 'correct horse battery',
      locale: 'ar',
    });

    expect(result.requiresEmailVerification).toBe(true);

    const { rows } = await tdb.pool.query<{
      email: string;
      email_verified_at: Date | null;
      locale: string;
      password_hash: string;
    }>('select email, email_verified_at, locale, password_hash from users where id = $1', [
      result.userId,
    ]);

    // Normalised at the boundary: stored lower-cased, so "Mona@..." and
    // "mona@..." cannot become two accounts.
    expect(rows[0]?.email).toBe('mona@example.test');
    expect(rows[0]?.email_verified_at).toBeNull();
    expect(rows[0]?.locale).toBe('ar');
    // Never the plaintext, and never a fast hash.
    expect(rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);

    const emails = emailQueue.ofTemplate('verify-email');
    expect(emails).toHaveLength(1);
    expect(emails[0]?.to).toBe('mona@example.test');
    expect(emails[0]?.data['verifyUrl']).toContain('https://app.fixflow.test/verify-email?token=');
  });

  /**
   * Registration is throttled per client address (2026-12-07).
   *
   * Twelve registrations in a row were accepted before this existed, each one an
   * Argon2id hash plus a queued email: an unauthenticated CPU sink and mail
   * relay. The limiter answers before the hash, so a blocked caller cannot even
   * spend the server's CPU on the request.
   */
  describe('registration throttling', () => {
    it('refuses registration past the limit, before hashing', async () => {
      const limiter = new RateLimiter(new FakeRedis(), {
        name: 'register-test',
        limit: 2,
        windowMs: 1_000,
      });
      const limited = new AuthService({
        db: tdb.db,
        emailQueue,
        sessions,
        webBaseUrl: 'https://app.fixflow.test',
        registerLimiter: limiter,
        now: () => clock,
      });

      const attempt = (email: string, ip: string) =>
        limited
          .register({ name: 'مسجّل', email, password: 'correct horse battery' }, { ip })
          .catch((error: { code?: string }) => error);

      await attempt('first@example.test', '203.0.113.9');
      await attempt('second@example.test', '203.0.113.9');

      const blocked = await attempt('third@example.test', '203.0.113.9');
      expect(blocked).toMatchObject({ code: 'RATE_LIMITED', status: 429 });

      // Nothing was written for the blocked call, and no mail was queued for it.
      const { rows } = await tdb.pool.query<{ count: string }>(
        "select count(*)::text as count from users where email = 'third@example.test'",
      );
      expect(rows[0]?.count).toBe('0');
      expect(emailQueue.ofTemplate('verify-email').some((m) => m.to === 'third@example.test')).toBe(
        false,
      );

      // Another address is unaffected.
      await expect(
        limited.register(
          { name: 'آخر', email: 'elsewhere@example.test', password: 'correct horse battery' },
          { ip: '203.0.113.10' },
        ),
      ).resolves.toMatchObject({ userId: expect.any(String) });
    });
  });

  /**
   * Demo registration (P13-T12, 2026-12-06).
   *
   * The demo has no deliverable mailbox for a visitor, so waiting for a
   * confirmation link would end at a screen whose promise cannot be kept. The
   * account is created verified instead, and nothing is queued.
   */
  describe('demo mode', () => {
    function demoService(): AuthService {
      return new AuthService({
        db: tdb.db,
        emailQueue,
        sessions,
        webBaseUrl: 'https://app.fixflow.test',
        now: () => clock,
        demoMode: true,
      });
    }

    it('creates the account already verified and queues no email', async () => {
      const result = await demoService().register({
        name: 'زائر تجريبي',
        email: 'visitor@example.test',
        password: 'correct horse battery',
      });

      expect(result.requiresEmailVerification).toBe(false);

      const { rows } = await tdb.pool.query<{ email_verified_at: Date | null }>(
        'select email_verified_at from users where id = $1',
        [result.userId],
      );
      expect(rows[0]?.email_verified_at).not.toBeNull();

      // No token to spend and no job for the worker: there is no mail path at all.
      expect(emailQueue.ofTemplate('verify-email')).toHaveLength(0);
      const tokens = await tdb.pool.query('select id from auth_tokens');
      expect(tokens.rows).toHaveLength(0);
    });

    it('lets the new account sign in immediately', async () => {
      const demo = demoService();
      await demo.register({
        name: 'زائر تجريبي',
        email: 'visitor2@example.test',
        password: 'correct horse battery',
      });

      const outcome = await demo.login(
        { email: 'visitor2@example.test', password: 'correct horse battery' },
        {},
      );

      expect(outcome).toMatchObject({ userId: expect.any(String) });
    });

    it('keeps the ordinary verification flow out of demo mode', async () => {
      // The default service in this file has no `demoMode`, which is what a real
      // deployment constructs: the two modes must not drift.
      const result = await auth.register({
        name: 'سامي',
        email: 'real@example.test',
        password: 'correct horse battery',
      });

      expect(result.requiresEmailVerification).toBe(true);
      expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);
    });
  });

  it('stores only the hash of the token it emailed', async () => {
    await auth.register({
      name: 'سامي',
      email: 'sami@example.test',
      password: 'correct horse battery',
    });

    const rawToken = tokenFromLastEmail();
    const { rows } = await tdb.pool.query<{ token_hash: string; expires_at: Date }>(
      'select token_hash, expires_at from auth_tokens',
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).toBe(hashToken(rawToken));
    expect(rows[0]?.token_hash).not.toBe(rawToken);
    // 24 hours from the injected clock.
    expect(rows[0]?.expires_at.toISOString()).toBe('2026-11-28T09:00:00.000Z');
  });

  it('rejects a duplicate email with 409, case-insensitively', async () => {
    await auth.register({
      name: 'First',
      email: 'dup@example.test',
      password: 'correct horse battery',
    });

    await expect(
      auth.register({
        name: 'Second',
        email: 'DUP@example.test',
        password: 'correct horse battery',
      }),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN', status: 409 });

    // The failed attempt must not have created a second row or a second email.
    const { rows } = await tdb.pool.query('select id from users');
    expect(rows).toHaveLength(1);
    expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);
  });

  it('rejects a weak password with 422 and creates no user', async () => {
    await expect(
      auth.register({ name: 'Weak', email: 'weak@example.test', password: 'password123' }),
    ).rejects.toMatchObject({ code: 'WEAK_PASSWORD', status: 422 });

    const { rows } = await tdb.pool.query('select id from users');
    expect(rows).toHaveLength(0);
    expect(emailQueue.sent).toHaveLength(0);
  });

  it('rejects a password containing the email address', async () => {
    await expect(
      auth.register({
        name: 'Echo',
        email: 'ahmed.hassan@example.test',
        password: 'ahmed.hassan-2026',
      }),
    ).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
  });

  it('verifies the address and spends the token', async () => {
    const { userId } = await auth.register({
      name: 'Verified',
      email: 'verified@example.test',
      password: 'correct horse battery',
    });
    const token = tokenFromLastEmail();

    await expect(auth.verifyEmail({ token })).resolves.toEqual({ verified: true });

    const { rows } = await tdb.pool.query<{ email_verified_at: Date | null }>(
      'select email_verified_at from users where id = $1',
      [userId],
    );
    expect(rows[0]?.email_verified_at).not.toBeNull();
  });

  it('refuses a second use of the same token', async () => {
    await auth.register({
      name: 'Once',
      email: 'once@example.test',
      password: 'correct horse battery',
    });
    const token = tokenFromLastEmail();
    await auth.verifyEmail({ token });

    await expect(auth.verifyEmail({ token })).rejects.toMatchObject({
      code: 'TOKEN_USED',
      status: 410,
    });
  });

  it('refuses an expired token', async () => {
    await auth.register({
      name: 'Late',
      email: 'late@example.test',
      password: 'correct horse battery',
    });
    const token = tokenFromLastEmail();

    clock = new Date('2026-11-28T09:00:00.001Z');

    await expect(auth.verifyEmail({ token })).rejects.toMatchObject({
      code: 'TOKEN_EXPIRED',
      status: 410,
    });
  });

  it('refuses a token that does not exist, without revealing which part failed', async () => {
    await expect(auth.verifyEmail({ token: 'x'.repeat(43) })).rejects.toMatchObject({
      code: 'TOKEN_INVALID',
      status: 400,
    });
  });

  it('supersedes the previous link when the email is resent', async () => {
    await auth.register({
      name: 'Resend',
      email: 'resend@example.test',
      password: 'correct horse battery',
    });
    const firstToken = tokenFromLastEmail();

    clock = new Date(clock.getTime() + 61_000);
    await auth.resendVerification({ email: 'resend@example.test' });

    const tokens = await tdb.pool.query<{ token_hash: string; used_at: Date | null }>(
      'select token_hash, used_at from auth_tokens order by created_at',
    );
    // The old link is gone, not merely marked: two working links in two inboxes
    // is exactly the state a resend is meant to fix.
    expect(tokens.rows).toHaveLength(1);
    await expect(auth.verifyEmail({ token: firstToken })).rejects.toMatchObject({
      code: 'TOKEN_INVALID',
    });
  });

  it('sends at most one email per minute per address', async () => {
    await auth.register({
      name: 'Throttled',
      email: 'throttled@example.test',
      password: 'correct horse battery',
    });

    clock = new Date(clock.getTime() + 30_000);
    await auth.resendVerification({ email: 'throttled@example.test' });

    expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);

    clock = new Date(clock.getTime() + 31_000);
    await auth.resendVerification({ email: 'throttled@example.test' });

    expect(emailQueue.ofTemplate('verify-email')).toHaveLength(2);
  });

  it('answers identically for an unknown address and an already verified one', async () => {
    await auth.register({
      name: 'Known',
      email: 'known@example.test',
      password: 'correct horse battery',
    });
    await auth.verifyEmail({ token: tokenFromLastEmail() });

    // Neither call may throw or enqueue: the endpoint must not be an oracle.
    await expect(
      auth.resendVerification({ email: 'nobody@example.test' }),
    ).resolves.toBeUndefined();
    await expect(auth.resendVerification({ email: 'known@example.test' })).resolves.toBeUndefined();

    expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);
  });

  /** Registers and verifies, leaving a user who can log in. */
  async function verifiedUser(email = 'login@example.test', password = 'correct horse battery') {
    const { userId } = await auth.register({ name: 'مستخدم', email, password });
    await auth.verifyEmail({ token: tokenFromLastEmail() });
    emailQueue.sent.length = 0;
    return { userId, email, password };
  }

  describe('login', () => {
    it('opens a session and reports the user id', async () => {
      const { userId } = await verifiedUser();

      const outcome = await auth.login(
        { email: 'Login@Example.test', password: 'correct horse battery' },
        { ip: '203.0.113.7', userAgent: 'vitest' },
      );

      expect(outcome.userId).toBe(userId);
      // No tenant is chosen at login: that decision needs memberships.
      expect(outcome.activeTenantId).toBeNull();
      expect(outcome.sessionId).toEqual(expect.any(String));

      const session = await sessions.read(outcome.sessionId);
      expect(session).toMatchObject({ userId, activeTenantId: null, userAgent: 'vitest' });
    });

    it('rejects a wrong password with 401 and opens no session', async () => {
      await verifiedUser();

      await expect(
        auth.login({ email: 'login@example.test', password: 'wrong horse battery' }),
      ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });

      // Nothing must be written: a failed login cannot leave a usable session.
      expect(await sessions.destroyAllForUser(await userIdOf('login@example.test'))).toBe(0);
    });

    it('answers a wrong password and an unknown address identically', async () => {
      await verifiedUser();

      const wrongPassword = await auth
        .login({ email: 'login@example.test', password: 'wrong horse battery' })
        .catch((error: unknown) => error);
      const unknownAddress = await auth
        .login({ email: 'nobody@example.test', password: 'wrong horse battery' })
        .catch((error: unknown) => error);

      // Same code *and* same message: a different message is just as good an
      // oracle as a different status.
      expect(wrongPassword).toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });
      expect(unknownAddress).toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });
      expect((unknownAddress as Error).message).toBe((wrongPassword as Error).message);
    });

    it('refuses an unverified address with 403 and re-sends the link', async () => {
      const { userId } = await auth.register({
        name: 'غير مؤكد',
        email: 'unverified@example.test',
        password: 'correct horse battery',
      });
      expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);

      await expect(
        auth.login({ email: 'unverified@example.test', password: 'correct horse battery' }),
      ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED', status: 403 });

      // A second mail goes out so the person is not stuck, and no session exists.
      expect(emailQueue.ofTemplate('verify-email')).toHaveLength(2);
      expect(await sessions.destroyAllForUser(userId)).toBe(0);
    });

    it('still rejects an unverified login when the re-send fails', async () => {
      await auth.register({
        name: 'غير مؤكد',
        email: 'unverified2@example.test',
        password: 'correct horse battery',
      });
      emailQueue.failWith = new Error('smtp down');

      // The reason for the rejection must survive a broken mailer: a 500 here
      // would tell the client nothing and look like a server bug.
      await expect(
        auth.login({ email: 'unverified2@example.test', password: 'correct horse battery' }),
      ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED', status: 403 });
    });

    it('counts attempts before checking the password', async () => {
      const limiter = new RateLimiter(new FakeRedis(), {
        name: 'login-test',
        limit: 2,
        windowMs: 1_000,
      });
      const limited = new AuthService({
        db: tdb.db,
        emailQueue,
        sessions,
        webBaseUrl: 'https://app.fixflow.test',
        loginLimiter: limiter,
        now: () => clock,
      });

      await verifiedUser();
      await limited
        .login({ email: 'login@example.test', password: 'bad' }, { ip: '198.51.100.1' })
        .catch(() => {});
      await limited
        .login({ email: 'login@example.test', password: 'bad' }, { ip: '198.51.100.1' })
        .catch(() => {});

      // Third attempt is blocked *before* the password is looked at, so even the
      // correct one is refused: that is what makes the limit worth anything.
      await expect(
        limited.login(
          { email: 'login@example.test', password: 'correct horse battery' },
          { ip: '198.51.100.1' },
        ),
      ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });

      // A different address is unaffected: the key includes the account, so a
      // shared office IP cannot lock out a colleague.
      await expect(
        limited.login(
          { email: 'login@example.test', password: 'correct horse battery' },
          { ip: '198.51.100.2' },
        ),
      ).resolves.toMatchObject({ userId: expect.any(String) });
    });
  });

  describe('logout and getMe', () => {
    it('returns the signed-in user', async () => {
      const { userId } = await verifiedUser();
      const { sessionId } = await auth.login({
        email: 'login@example.test',
        password: 'correct horse battery',
      });

      const { me } = await auth.getMe(sessionId);

      expect(me).toMatchObject({
        id: userId,
        email: 'login@example.test',
        name: 'مستخدم',
        activeTenantId: null,
      });
      expect(me.emailVerifiedAt).toEqual(expect.any(String));
    });

    it('destroys the session on logout and stays quiet a second time', async () => {
      await verifiedUser();
      const { sessionId } = await auth.login({
        email: 'login@example.test',
        password: 'correct horse battery',
      });

      await auth.logout(sessionId);
      await expect(auth.getMe(sessionId)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });

      // Idempotent: a second logout, or one with no cookie at all, is not an error.
      await expect(auth.logout(sessionId)).resolves.toBeUndefined();
      await expect(auth.logout(null)).resolves.toBeUndefined();
    });

    it('rejects a missing or unknown session with 401', async () => {
      await expect(auth.getMe(null)).rejects.toMatchObject({
        code: 'SESSION_EXPIRED',
        status: 401,
      });
      await expect(auth.getMe('no-such-session')).rejects.toMatchObject({
        code: 'SESSION_EXPIRED',
        status: 401,
      });
    });

    it('destroys a session whose user was deleted', async () => {
      const { userId } = await verifiedUser();
      const { sessionId } = await auth.login({
        email: 'login@example.test',
        password: 'correct horse battery',
      });

      await tdb.pool.query('delete from users where id = $1', [userId]);

      // A deleted account must not keep a working cookie: the session is not
      // merely rejected, it is cleaned up.
      await expect(auth.getMe(sessionId)).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
      expect(await sessions.read(sessionId)).toBeNull();
    });

    it('slides the session expiry only after the touch interval', async () => {
      await verifiedUser();
      const { sessionId } = await auth.login({
        email: 'login@example.test',
        password: 'correct horse battery',
      });

      // Immediately after login the session was just written; no renewal.
      expect((await auth.getMe(sessionId)).renewed).toBe(false);

      clock = new Date(clock.getTime() + 61_000);
      const { renewed, session } = await auth.getMe(sessionId);

      expect(renewed).toBe(true);
      expect(session.lastSeenAt).toBe(clock.toISOString());
    });
  });

  async function userIdOf(email: string): Promise<string> {
    const { rows } = await tdb.pool.query<{ id: string }>('select id from users where email = $1', [
      email,
    ]);
    const id = rows[0]?.id;
    if (!id) throw new Error(`no user for ${email}`);
    return id;
  }
});
