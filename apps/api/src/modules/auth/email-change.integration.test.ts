import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { FakeRedis } from '../../../test/helpers/fake-redis.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';

import { AuthService } from './service.js';
import { SessionStore } from './session-store.js';

import type { EmailTemplate } from '../../lib/email-queue.js';

/**
 * Changing the address on an account (P3-T7).
 *
 * The rule this suite exists for: **nothing moves until both inboxes agree**. One
 * confirmation is a half-finished authorisation, and an account whose address
 * moved on one click is an account a stolen session can steal.
 */
describe('AuthService email change', () => {
  const PASSWORD = 'correct horse battery';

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

  function lastToken(template: EmailTemplate, key: 'verifyUrl' | 'confirmUrl'): string {
    const messages = emailQueue.ofTemplate(template);
    const message = messages[messages.length - 1];
    const token = new URL(message?.data[key] ?? '').searchParams.get('token');
    if (!token) throw new Error(`no token in the queued ${template} email`);
    return token;
  }

  async function signedInUser(email = 'mona@example.test'): Promise<{
    userId: string;
    sessionId: string;
  }> {
    const { userId } = await auth.register({
      name: 'منى',
      email,
      password: PASSWORD,
      locale: 'en',
    });
    await auth.verifyEmail({ token: lastToken('verify-email', 'verifyUrl') });
    const session = await auth.login({ email, password: PASSWORD });
    return { userId, sessionId: session.sessionId };
  }

  async function storedEmail(userId: string): Promise<string | undefined> {
    const { rows } = await tdb.pool.query<{ email: string }>(
      'select email from users where id = $1',
      [userId],
    );
    return rows[0]?.email;
  }

  it('mails both addresses and changes nothing yet', async () => {
    const { userId, sessionId } = await signedInUser();

    await auth.requestEmailChange(sessionId, { newEmail: 'Mona.New@Example.test' });

    const oldSide = emailQueue.ofTemplate('email-change-old');
    const newSide = emailQueue.ofTemplate('email-change-new');

    expect(oldSide).toHaveLength(1);
    expect(newSide).toHaveLength(1);
    expect(oldSide[0]?.to).toBe('mona@example.test');
    expect(newSide[0]?.to).toBe('mona.new@example.test');
    // The owner of the current address is told which address is being added.
    expect(oldSide[0]?.data['detail']).toBe('mona.new@example.test');
    expect(oldSide[0]?.data['confirmUrl']).not.toBe(newSide[0]?.data['confirmUrl']);

    expect(await storedEmail(userId)).toBe('mona@example.test');
  });

  it('changes the email only after both sides are confirmed', async () => {
    const { userId, sessionId } = await signedInUser();
    await auth.requestEmailChange(sessionId, { newEmail: 'mona.new@example.test' });

    const first = await auth.confirmEmailChange({
      token: lastToken('email-change-old', 'confirmUrl'),
    });

    expect(first).toEqual({ status: 'awaiting_other_confirmation' });
    expect(await storedEmail(userId)).toBe('mona@example.test');
    // The old credentials still work: one confirmation grants nothing.
    await expect(
      auth.login({ email: 'mona@example.test', password: PASSWORD }),
    ).resolves.toMatchObject({ userId });

    const second = await auth.confirmEmailChange({
      token: lastToken('email-change-new', 'confirmUrl'),
    });

    expect(second).toEqual({ status: 'changed', email: 'mona.new@example.test' });
    expect(await storedEmail(userId)).toBe('mona.new@example.test');

    await expect(
      auth.login({ email: 'mona.new@example.test', password: PASSWORD }),
    ).resolves.toMatchObject({ userId });
    await expect(
      auth.login({ email: 'mona@example.test', password: PASSWORD }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('accepts the two confirmations in either order', async () => {
    const { userId, sessionId } = await signedInUser();
    await auth.requestEmailChange(sessionId, { newEmail: 'mona.new@example.test' });

    // New side first: the row must not assume the old-address click comes first.
    const first = await auth.confirmEmailChange({
      token: lastToken('email-change-new', 'confirmUrl'),
    });
    expect(first).toEqual({ status: 'awaiting_other_confirmation' });
    expect(await storedEmail(userId)).toBe('mona@example.test');

    const second = await auth.confirmEmailChange({
      token: lastToken('email-change-old', 'confirmUrl'),
    });
    expect(second).toEqual({ status: 'changed', email: 'mona.new@example.test' });
    expect(await storedEmail(userId)).toBe('mona.new@example.test');
  });

  it('refuses a confirmation link that was already spent', async () => {
    const { sessionId } = await signedInUser();
    await auth.requestEmailChange(sessionId, { newEmail: 'mona.new@example.test' });

    const oldToken = lastToken('email-change-old', 'confirmUrl');
    const newToken = lastToken('email-change-new', 'confirmUrl');

    await auth.confirmEmailChange({ token: oldToken });
    await auth.confirmEmailChange({ token: newToken });

    await expect(auth.confirmEmailChange({ token: oldToken })).rejects.toMatchObject({
      code: 'TOKEN_USED',
    });
    await expect(auth.confirmEmailChange({ token: newToken })).rejects.toMatchObject({
      code: 'TOKEN_USED',
    });
  });

  it('refuses an address that already belongs to another account', async () => {
    await auth.register({
      name: 'سامي',
      email: 'sami@example.test',
      password: PASSWORD,
      locale: 'en',
    });
    const { sessionId } = await signedInUser();

    await expect(
      auth.requestEmailChange(sessionId, { newEmail: 'Sami@Example.test' }),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });

    expect(emailQueue.ofTemplate('email-change-old')).toHaveLength(0);
  });

  it('refuses to start while the current address is unverified', async () => {
    const { userId } = await auth.register({
      name: 'نور',
      email: 'nour@example.test',
      password: PASSWORD,
      locale: 'en',
    });
    // A session that exists while the address is still unverified: the old-side
    // confirmation would prove nothing, so the change must not start at all.
    const session = await sessions.create({ userId });

    await expect(
      auth.requestEmailChange(session.id, { newEmail: 'nour.new@example.test' }),
    ).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });

    expect(emailQueue.ofTemplate('email-change-old')).toHaveLength(0);
  });

  it('requires a live session', async () => {
    await expect(
      auth.requestEmailChange(null, { newEmail: 'someone@example.test' }),
    ).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
  });

  it('answers 429 with a retry delay instead of silently ignoring a repeat request', async () => {
    const { sessionId } = await signedInUser();
    await auth.requestEmailChange(sessionId, { newEmail: 'mona.new@example.test' });

    await expect(
      auth.requestEmailChange(sessionId, { newEmail: 'mona.other@example.test' }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    // One request, one pair of emails: the throttle must not double the mail.
    expect(emailQueue.ofTemplate('email-change-old')).toHaveLength(1);
    expect(emailQueue.ofTemplate('email-change-new')).toHaveLength(1);
  });

  it('refuses an expired confirmation link', async () => {
    const { userId, sessionId } = await signedInUser();
    await auth.requestEmailChange(sessionId, { newEmail: 'mona.new@example.test' });

    clock = new Date(clock.getTime() + 25 * 60 * 60 * 1000);

    await expect(
      auth.confirmEmailChange({ token: lastToken('email-change-old', 'confirmUrl') }),
    ).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
    expect(await storedEmail(userId)).toBe('mona@example.test');
  });
});
