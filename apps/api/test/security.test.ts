import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import express from 'express';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { limiterAddress } from '../src/lib/limiter-address.js';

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

  /**
   * Trusting a proxy and keying a limiter on `req.ip` are incompatible (2026-12-07).
   *
   * With `TRUST_PROXY_HOPS=1` — the development and single-proxy deployment
   * setting — Express fills `req.ip` from `X-Forwarded-For`, which the caller
   * writes. The Strix scan sent fourteen failed logins with a different address
   * each time and never met the ten-per-window limit: every one got a fresh
   * bucket. Six demo sandboxes came out of a three-per-hour budget the same way.
   *
   * The limiters are now keyed on `limiterAddress`, the socket peer. This asserts
   * the property that made the bypass work is no longer what the limiters read —
   * i.e. that a forged header cannot change the value they key on. It runs the
   * real middleware pipeline with proxy trust on, because the bug only exists in
   * that configuration.
   */
  it('keys rate-limit addresses on the socket, not on a forged header', async () => {
    // A bare Express app with the same trust setting: `createApp` mounts its 404
    // fallback before any router a test could add, so the probe has to stand in the
    // same configuration (trust proxy = 1) rather than inside the real pipeline.
    const trusted = express();
    trusted.set('trust proxy', 1);

    const seen: string[] = [];
    trusted.post('/probe', (req, res) => {
      seen.push(req.ip ?? 'undefined-ip');
      seen.push(limiterAddress(req));
      res.status(200).json({ ok: true });
    });

    await request(trusted).post('/probe').set('X-Forwarded-For', '198.51.100.7').send({});
    await request(trusted).post('/probe').set('X-Forwarded-For', '198.51.100.8').send({});

    const [ipOne, limiterOne, ipTwo, limiterTwo] = seen;

    // The premise: `req.ip` really does follow the header when a proxy is trusted.
    expect(ipOne).toBe('198.51.100.7');
    expect(ipTwo).toBe('198.51.100.8');

    // The fix: the limiter key does not move, so both attempts share one bucket.
    expect(limiterOne).toBe(limiterTwo);
    expect(limiterOne).not.toBe(ipOne);
    expect(limiterOne).not.toBe(ipTwo);
  });

  /**
   * The rate-limited routes must actually call the helper.
   *
   * A correct helper that a route ignores changes nothing; the scan's bypass came
   * from `req.ip` being read directly. This checks the four call sites the findings
   * named, so a future edit cannot quietly reintroduce a forgeable key.
   */
  it('routes the rate-limited endpoints through limiterAddress', () => {
    // Comments mention `req.ip` on purpose (they explain why it is wrong), so the
    // assertions run on code with the comments removed.
    const code = (path: string): string =>
      readFileSync(resolve(process.cwd(), path), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');

    const authRoutes = code('src/modules/auth/routes.ts');
    const demoRoutes = code('src/modules/demo/routes.ts');

    // Login, register and forgot-password: three limiter keys, none from `req.ip`.
    expect(authRoutes.match(/limiterAddress\(req\)/g)).toHaveLength(3);
    expect(authRoutes).not.toMatch(/req\.ip/);

    // The anonymous sandbox budget.
    expect(demoRoutes).toMatch(/service\.create\(limiterAddress\(req\)\)/);
    expect(demoRoutes).not.toMatch(/req\.ip/);
  });
});
