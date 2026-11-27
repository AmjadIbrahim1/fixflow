import { describe, expect, it, vi } from 'vitest';

import { createTestApp, request } from '../../test/helpers/app.js';

/** Health check probes are injected so tests never touch real infrastructure. */
describe('health routes', () => {
  it('answers liveness without consulting any dependency', async () => {
    const probe = vi.fn().mockRejectedValue(new Error('must not be called'));
    const app = createTestApp({ readinessChecks: { database: probe } });

    const response = await request(app).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    // Liveness answers "is this process alive?", so a failing dependency must not
    // restart it. Only readiness is allowed to look outward.
    expect(probe).not.toHaveBeenCalled();
  });

  it('answers readiness 200 when every check passes', async () => {
    const app = createTestApp({
      readinessChecks: {
        database: vi.fn().mockResolvedValue(undefined),
        redis: vi.fn().mockResolvedValue(undefined),
      },
    });

    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: 'ok',
      checks: { database: 'ok', redis: 'ok' },
    });
  });

  it('answers readiness 503 and names the failing check', async () => {
    const app = createTestApp({
      readinessChecks: {
        database: vi.fn().mockRejectedValue(new Error('connection refused')),
        redis: vi.fn().mockResolvedValue(undefined),
      },
    });

    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('unavailable');
    // Named, not just "failed": an operator reading the probe needs to know which
    // dependency to look at.
    expect(response.body.checks).toEqual({ database: 'failed', redis: 'ok' });
  });

  it('reports every failing check, not just the first', async () => {
    const app = createTestApp({
      readinessChecks: {
        database: vi.fn().mockRejectedValue(new Error('down')),
        redis: vi.fn().mockRejectedValue(new Error('down')),
      },
    });

    const response = await request(app).get('/health/ready');

    // Stopping at the first failure would make an operator fix dependencies one
    // restart at a time.
    expect(response.status).toBe(503);
    expect(response.body.checks).toEqual({ database: 'failed', redis: 'failed' });
  });

  it('reports healthy with no checks registered, which is why the process wires one', async () => {
    // Documented rather than endorsed: an empty check set answers 200 by
    // definition, so `server.ts` must always register the database and redis
    // probes. Without them, readiness is decorative.
    const app = createTestApp({ readinessChecks: {} });

    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', checks: {} });
  });

  it('never leaks a failure reason to the probe response', async () => {
    const app = createTestApp({
      readinessChecks: {
        database: vi.fn().mockRejectedValue(new Error('postgres://user:s3cret@host/db refused')),
      },
    });

    const response = await request(app).get('/health/ready');

    // Probe output is unauthenticated; a connection string in it is a credential
    // leak with a friendly status code.
    expect(JSON.stringify(response.body)).not.toContain('s3cret');
  });
});
