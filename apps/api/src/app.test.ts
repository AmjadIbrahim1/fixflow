import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from './app.js';

const testEnv = {
  nodeEnv: 'test' as const,
  corsOrigins: [],
  silentLogs: true,
};

describe('createApp', () => {
  it('answers GET /health/live with 200 and a status payload', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('does not leak the express implementation header', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/health/live');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('returns the error envelope for an unknown route', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/definitely-not-a-route');

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('returns the error envelope for an unknown path under the api prefix', async () => {
    const app = createApp({ env: testEnv });

    const response = await request(app).get('/api/v1/no-such-module');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
    expect(response.body.error.message).toContain('/api/v1/no-such-module');
  });

  it('honours a custom api prefix', async () => {
    const app = createApp({ env: testEnv, apiPrefix: '/api/v2' });

    const response = await request(app).get('/api/v2/anything');

    expect(response.status).toBe(404);
    expect(response.body.error.message).toContain('/api/v2/anything');
  });

  it('keeps probes independent of the api prefix', async () => {
    const app = createApp({ env: testEnv, apiPrefix: '/api/v2' });

    const response = await request(app).get('/health/live');

    expect(response.status).toBe(200);
  });
});
