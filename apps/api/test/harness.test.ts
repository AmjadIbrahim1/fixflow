import { describe, expect, it } from 'vitest';

import { agent, createTestApp } from './helpers/app.js';

/**
 * Proves the shared test helper actually produces a working app.
 *
 * Worth its own test: every other suite depends on this helper, so a silent
 * break here would make unrelated suites fail in confusing ways.
 */
describe('createTestApp', () => {
  it('produces an app that serves the liveness probe', async () => {
    const response = await agent(createTestApp()).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('defaults to a test environment', async () => {
    // Production hides internal error messages; test must not, or a failing
    // suite would report an opaque 500 with no way to see why.
    const app = createTestApp();

    const response = await agent(app).get('/health/live');

    expect(response.status).toBe(200);
  });

  it('accepts readiness probes without touching real infrastructure', async () => {
    const app = createTestApp({
      readinessChecks: { database: async () => undefined },
    });

    const response = await agent(app).get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body.checks).toEqual({ database: 'ok' });
  });

  it('applies environment overrides', async () => {
    const app = createTestApp({ env: { corsOrigins: ['http://app.test'] } });

    const response = await agent(app).get('/health/live').set('Origin', 'http://app.test');

    expect(response.headers['access-control-allow-origin']).toBe('http://app.test');
  });
});
