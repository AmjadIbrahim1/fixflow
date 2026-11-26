import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from './app.js';

describe('createApp', () => {
  it('answers GET /health/live with 200 and a status payload', async () => {
    const app = createApp();

    const response = await request(app).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('does not leak the express implementation header', async () => {
    const app = createApp();

    const response = await request(app).get('/health/live');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('returns the error envelope for an unknown route', async () => {
    const app = createApp();

    const response = await request(app).get('/definitely-not-a-route');

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });
});
