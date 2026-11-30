import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';
import { RecordingRealtimeEmitter } from '../../realtime/emitter.js';

import { AuthService, hashToken } from './service.js';
import { SessionStore } from './session-store.js';

import type { EmailTemplate } from '../../lib/email-queue.js';

/**
 * Password reset against real SQL (P3-T7).
 *
 * The rules are enforced by the schema and by conditional updates: one live
 * token per purpose, a single-use conditional `used_at` write, and an expiring
 * row. A fake repository would let every one of them be wrong, so this suite
 * runs on the same migrations the product deploys.
 */
describe('AuthService password reset', () => {
  const PASSWORD = 'correct horse battery';

  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let sessions: SessionStore;
  let auth: AuthService;
  let realtime: RecordingRealtimeEmitter;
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
    realtime = new RecordingRealtimeEmitter();
    auth = new AuthService({
      db: tdb.db,
      emailQueue,
      sessions,
      webBaseUrl: 'https://app.fixflow.test',
      realtime,
      now: () => clock,
    });
  });

  function lastToken(template: EmailTemplate, key: string): string {
    const messages = emailQueue.ofTemplate(template);
    const message = messages[messages.length - 1];
    const token = new URL(message?.data[key] ?? '').searchParams.get('token');
    if (!token) throw new Error(`no token in the queued ${template} email`);
    return token;
  }

  /** A verified account, which is what `login` requires. */
  async function registerVerified(email: string): Promise<string> {
    const { userId } = await auth.register({
      name: 'منى',
      email,
      password: PASSWORD,
      locale: 'ar',
    });
    await auth.verifyEmail({ token: lastToken('verify-email', 'verifyUrl') });
    return userId;
  }

  it('answers identically for an unknown address and sends nothing', async () => {
    await expect(auth.forgotPassword({ email: 'ghost@example.test' })).resolves.toBeUndefined();

    expect(emailQueue.sent).toHaveLength(0);
    const { rows } = await tdb.pool.query('select 1 from auth_tokens');
    expect(rows).toHaveLength(0);
  });

  it('queues a 15-minute link and stores only its hash', async () => {
    await registerVerified('mona@example.test');

    await auth.forgotPassword({ email: 'Mona@Example.test' });

    const emails = emailQueue.ofTemplate('password-reset');
    expect(emails).toHaveLength(1);
    expect(emails[0]?.to).toBe('mona@example.test');
    expect(emails[0]?.data['resetUrl']).toContain('https://app.fixflow.test/reset-password?token=');

    const token = lastToken('password-reset', 'resetUrl');
    const { rows } = await tdb.pool.query<{
      purpose: string;
      token_hash: string;
      expires_at: Date;
    }>("select purpose, token_hash, expires_at from auth_tokens where purpose = 'password_reset'");

    expect(rows).toHaveLength(1);
    // Only the hash is stored: a database leak must not hand out working links.
    expect(rows[0]?.token_hash).toBe(hashToken(token));
    expect(rows[0]?.token_hash).not.toBe(token);
    expect(rows[0]?.expires_at.toISOString()).toBe('2026-11-27T09:15:00.000Z');
  });

  it('supersedes an older link instead of leaving two working ones', async () => {
    await registerVerified('mona@example.test');
    await auth.forgotPassword({ email: 'mona@example.test' });
    const firstToken = lastToken('password-reset', 'resetUrl');

    clock = new Date(clock.getTime() + 61_000);
    await auth.forgotPassword({ email: 'mona@example.test' });
    const secondToken = lastToken('password-reset', 'resetUrl');

    expect(secondToken).not.toBe(firstToken);

    const { rows } = await tdb.pool.query(
      "select 1 from auth_tokens where purpose = 'password_reset'",
    );
    expect(rows).toHaveLength(1);

    await expect(
      auth.resetPassword({ token: firstToken, password: 'a brand new passphrase' }),
    ).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    await expect(
      auth.resetPassword({ token: secondToken, password: 'a brand new passphrase' }),
    ).resolves.toEqual({ reset: true });
  });

  it('does not send a second mail inside the throttle window', async () => {
    await registerVerified('mona@example.test');
    await auth.forgotPassword({ email: 'mona@example.test' });
    const firstToken = lastToken('password-reset', 'resetUrl');

    await auth.forgotPassword({ email: 'mona@example.test' });

    expect(emailQueue.ofTemplate('password-reset')).toHaveLength(1);
    // The link already in the inbox is still the working one.
    await expect(
      auth.resetPassword({ token: firstToken, password: 'a brand new passphrase' }),
    ).resolves.toEqual({ reset: true });
  });

  it('changes the password, spends the link, and revokes every session', async () => {
    const userId = await registerVerified('mona@example.test');
    const firstLogin = await auth.login({ email: 'mona@example.test', password: PASSWORD });
    const secondLogin = await auth.login({ email: 'mona@example.test', password: PASSWORD });

    await auth.forgotPassword({ email: 'mona@example.test' });
    const token = lastToken('password-reset', 'resetUrl');

    await expect(
      auth.resetPassword({ token, password: 'an entirely new passphrase' }),
    ).resolves.toEqual({ reset: true });

    // Every session is gone, not just the one that asked: a reset is the action a
    // person takes when they believe someone else has access.
    await expect(sessions.read(firstLogin.sessionId)).resolves.toBeNull();
    await expect(sessions.read(secondLogin.sessionId)).resolves.toBeNull();
    // A live socket authenticated by one of those sessions must be closed too; a
    // revoked cookie is not a revocation if the second door stays open.
    expect(realtime.evicted).toEqual([userId]);

    await expect(
      auth.login({ email: 'mona@example.test', password: PASSWORD }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(
      auth.login({ email: 'mona@example.test', password: 'an entirely new passphrase' }),
    ).resolves.toMatchObject({ userId });

    // Single use, even for the person who just used it successfully.
    await expect(
      auth.resetPassword({ token, password: 'yet another passphrase' }),
    ).rejects.toMatchObject({ code: 'TOKEN_USED' });
  });

  it('refuses a link older than its 15 minutes', async () => {
    await registerVerified('mona@example.test');
    await auth.forgotPassword({ email: 'mona@example.test' });
    const token = lastToken('password-reset', 'resetUrl');

    clock = new Date(clock.getTime() + 16 * 60 * 1000);

    await expect(
      auth.resetPassword({ token, password: 'an entirely new passphrase' }),
    ).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
  });

  it('rejects a weak password without spending the link', async () => {
    await registerVerified('mona@example.test');
    await auth.forgotPassword({ email: 'mona@example.test' });
    const token = lastToken('password-reset', 'resetUrl');

    await expect(auth.resetPassword({ token, password: 'aaaaaaaaaaaaaaaa' })).rejects.toMatchObject(
      { code: 'WEAK_PASSWORD' },
    );

    // The link survives a rejected attempt: otherwise a typo costs the person
    // another email and another wait.
    await expect(
      auth.resetPassword({ token, password: 'an entirely new passphrase' }),
    ).resolves.toEqual({ reset: true });
  });

  it('treats a completed reset as proof of the address, so an unverified account can sign in', async () => {
    // Reset links go to the address on the account. Following one proves exactly
    // what the verification link proves, so a person whose verification mail was
    // lost is not trapped: reset, then sign in.
    await auth.register({
      name: 'نور',
      email: 'nour@example.test',
      password: PASSWORD,
      locale: 'ar',
    });

    await auth.forgotPassword({ email: 'nour@example.test' });
    const token = lastToken('password-reset', 'resetUrl');

    await auth.resetPassword({ token, password: 'an entirely new passphrase' });

    await expect(
      auth.login({ email: 'nour@example.test', password: 'an entirely new passphrase' }),
    ).resolves.toMatchObject({ userId: expect.any(String) });
  });
});
