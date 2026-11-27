import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { startTestDatabase, type TestDatabase } from '../../../test/helpers/database.js';
import { createApp } from '../../app.js';
import { InMemoryEmailQueue } from '../../lib/email-queue.js';

import { AuthService } from './service.js';


/**
 * The auth routes over real HTTP (P3-T5).
 *
 * These tests exist for the layer the service tests cannot see: body
 * validation, status codes, and the error envelope the web client parses. A
 * handler that returns the right result wrapped in the wrong shape is a bug the
 * service suite would happily pass.
 */
const testEnv = {
  nodeEnv: 'test' as const,
  corsOrigins: [],
  silentLogs: true,
};

describe('auth routes', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    emailQueue = new InMemoryEmailQueue();
    app = createApp({
      env: testEnv,
      dependencies: {
        auth: new AuthService({
          db: tdb.db,
          emailQueue,
          webBaseUrl: 'https://app.fixflow.test',
        }),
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
    const response = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ token: 'nope' });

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
    const bare = createApp({ env: testEnv, enableDocs: false });

    const response = await request(bare).post('/api/v1/auth/register').send(registration);

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('INTERNAL_ERROR');
    expect(response.body.error.message).toContain('auth');
  });
});
