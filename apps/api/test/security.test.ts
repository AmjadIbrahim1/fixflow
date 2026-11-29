import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';

import { createTestApp, request } from './helpers/app.js';

import type { AppEnv } from '../src/app.js';
import type { Express } from 'express';

/**
 * Stack-level security behaviour (2026-11-29 audit).
 *
 * These exercise the real `createApp` pipeline, because the two defects they cover
 * were both ordering bugs that no isolated unit test could see: the CSRF origin
 * check ran after the body parsers, and the proxy trust was unconditional.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

function app(env: Partial<AppEnv> = {}, trustProxy?: number): Express {
  return createApp({
    env: { nodeEnv: 'test', corsOrigins: [APP_ORIGIN], silentLogs: true, ...env },
    ...(trustProxy === undefined ? {} : { trustProxy }),
  });
}

describe('origin guard ordering', () => {
  it('refuses a foreign origin before parsing the body', async () => {
    const response = await request(createTestApp({ env: { corsOrigins: [APP_ORIGIN] } }))
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      // Malformed on purpose: if the parser ran first this would be a 400
      // VALIDATION_ERROR from the JSON body parser instead.
      .send('{"email":');

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CSRF_ORIGIN_REJECTED');
  });

  it('rejects a body from an allowed origin with 400, proving the parser still runs', async () => {
    const response = await request(createTestApp({ env: { corsOrigins: [APP_ORIGIN] } }))
      .post('/api/v1/auth/login')
      .set('Origin', APP_ORIGIN)
      .set('Content-Type', 'application/json')
      .send('{"email":');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('lets a read through with no origin at all', async () => {
    // Probes, curl, and server-to-server calls carry no Origin; they are not CSRF
    // candidates and must not be refused by the guard.
    const response = await request(createTestApp()).get('/health/live');

    expect(response.status).toBe(200);
  });
});

describe('proxy trust', () => {
  it('trusts no forwarded address by default', () => {
    // `app.get('trust proxy')` is false, so `req.ip` is the socket address and a
    // forged X-Forwarded-For cannot buy a fresh rate-limit bucket.
    expect(app().get('trust proxy')).toBe(false);
    expect(app({}, 0).get('trust proxy')).toBe(false);
  });

  it('trusts exactly the configured number of hops', () => {
    expect(app({}, 1).get('trust proxy')).toBe(1);
    expect(app({}, 2).get('trust proxy')).toBe(2);
  });
});
