import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../app.js';

const allowedOrigin = 'http://127.0.0.1:5173';

function buildApp() {
  return createApp({
    env: {
      nodeEnv: 'test',
      corsOrigins: [allowedOrigin],
      logLevel: 'silent',
    },
  });
}

describe('security middleware', () => {
  it('does not expose the express implementation header', async () => {
    const response = await request(buildApp()).get('/health/live');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('sets the standard security headers from helmet', async () => {
    const response = await request(buildApp()).get('/health/live');

    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBeDefined();
    expect(response.headers['strict-transport-security']).toBeUndefined();
  });

  it('allows an allowlisted origin with credentials', async () => {
    const response = await request(buildApp())
      .get('/health/live')
      .set('Origin', allowedOrigin);

    expect(response.headers['access-control-allow-origin']).toBe(allowedOrigin);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
  });

  it('omits the CORS header for a disallowed origin', async () => {
    const response = await request(buildApp())
      .get('/health/live')
      .set('Origin', 'http://evil.test');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers a preflight from an allowed origin', async () => {
    const response = await request(buildApp())
      .options('/health/live')
      .set('Origin', allowedOrigin)
      .set('Access-Control-Request-Method', 'GET');

    expect(response.status).toBeLessThan(300);
    expect(response.headers['access-control-allow-origin']).toBe(allowedOrigin);
  });

  it('answers a preflight from a disallowed origin without the CORS header', async () => {
    const response = await request(buildApp())
      .options('/health/live')
      .set('Origin', 'http://evil.test')
      .set('Access-Control-Request-Method', 'GET');

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('exposes the request id so a browser client can read it', async () => {
    const response = await request(buildApp()).get('/health/live');

    expect(response.headers['x-request-id']).toBeDefined();
  });

  it('rejects a JSON body larger than the configured limit with 413', async () => {
    // The limit is enforced by the parser, so the request must reach a real
    // route to prove the parser (not the 404 handler) rejected it.
    const response = await request(buildApp())
      .post('/api/v1/echo')
      .set('Content-Type', 'application/json')
      .send({ payload: 'x'.repeat(2 * 1024 * 1024) });

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});
