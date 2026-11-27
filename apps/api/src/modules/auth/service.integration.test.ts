import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';

import { AuthService, hashToken } from './service.js';

/**
 * Registration and verification against real SQL (P3-T5).
 *
 * Everything asserted here is decided by the database: the lower-cased unique
 * index that makes an email unique, the partial unique index that allows only
 * one live token per purpose, and the conditional update that makes a token
 * single-use. A fake repository would let all three be wrong.
 */
describe('AuthService registration and verification', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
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
    auth = new AuthService({
      db: tdb.db,
      emailQueue,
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
      auth.register({ name: 'Second', email: 'DUP@example.test', password: 'correct horse battery' }),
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
    await expect(auth.resendVerification({ email: 'nobody@example.test' })).resolves.toBeUndefined();
    await expect(auth.resendVerification({ email: 'known@example.test' })).resolves.toBeUndefined();

    expect(emailQueue.ofTemplate('verify-email')).toHaveLength(1);
  });
});
