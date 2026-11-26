import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../app.js';

/** Health check probes are injected so tests never touch real infrastructure. */
describe('health routes', () => {
  it('answers liveness without consulting any dependency', async () => {
    const probe = vi.fn().mockRejectedValue(new Error('must not be called'));
    const app = createApp({
      env: { nodeEnv: 'test', corsOrigins: [], logLevel: 'silent' },
      readinessChecks: { database: probe },
    });

    const response = await request(app).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(probe).not.toHaveBeenCalled();
  });

  it('answers readiness 200 when every check passes', async () => {
    const app = createApp({
      env: { nodeEnv: 'test', corsOrigins: [], logLevel: 'silent' },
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
    const app = createApp({
      env: { nodeEnv: 'test', corsOrigins: [], logLevel: 'silent' },
      readinessChecks: {
        database: vi.fn().mockRejectedValue(new Error('connection refused')),
        redis: vi.fn().mockResolvedValue(undefined),
      },
    });

    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('unavailable');
    expect(response.body.checks).toEqual({ database: 'failed', redis: 'ok' });
  });

  it('reports every failing check, not just the first', async () => {
    const app = createApp({
      env: { nodeEnv: 'test', corsOrigins: [], logLevel: 'silent' },
      readinessChecks: {
        database: vi.fn().mockRejectedValue(new Error('down')),
        redis: vi.fn().mockRejectedValue(new Error('down')),
      },
    });

    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.checks).toEqual({ database: 'failed', redis: 'failed' });
  });

  it('reports healthy with no checks registered, which is why the process wires one', async () => {
    // Documented rather than endorsed: an empty check set answers 200 by
    // definition, so `server.ts` must always register the database probe.
    // Without it, readiness is decorative.
    const app = createApp({
      env: { nodeEnv: 'test', corsOrigins: [], logLevel: 'silent' },
      readinessChecks: {},
    });

    const response = await request(app).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', checks: {} });
  });

  it('never leaks a failure reason to the probe response', async () => {
    const app = createApp({
      env: { nodeEnv: 'test', corsOrigins: [], logLevel: 'silent' },
      readinessChecks: {
        database: vi.fn().mockRejectedValue(new Error('postgres://user:s3cret@host/db refused')),
      },
    });

    const response = await request(app).get('/health/ready');

    expect(JSON.stringify(response.body)).not.toContain('s3cret');
  });
});
