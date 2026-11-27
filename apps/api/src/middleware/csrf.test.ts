import express, { type Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { originGuard } from './csrf.js';
import { errorHandler } from './error-handler.js';

/**
 * The guard answers one question — "did this state-changing request come from a
 * page we serve?" — so the tests walk every way a request can answer it, including
 * the deliberate hole and the fail-closed edges.
 */
const ALLOWED = ['https://app.fixflow.test'];

function buildApp(allowed: readonly string[] = ALLOWED): Express {
  const app = express();
  app.use(express.json());
  app.use(originGuard(allowed));

  app.get('/state', (_req, res) => {
    res.json({ ok: true });
  });
  app.post('/state', (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler({ nodeEnv: 'test' }));

  return app;
}

describe('originGuard', () => {
  it('allows a state-changing request from an allowed origin', async () => {
    const response = await request(buildApp())
      .post('/state')
      .set('Origin', 'https://app.fixflow.test')
      .send({});

    expect(response.status).toBe(200);
  });

  it('refuses a state-changing request from a foreign origin', async () => {
    const response = await request(buildApp())
      .post('/state')
      .set('Origin', 'https://evil.example.test')
      .send({});

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CSRF_ORIGIN_REJECTED');
  });

  it('refuses `Origin: null`, which is what a sandboxed frame sends', async () => {
    const response = await request(buildApp()).post('/state').set('Origin', 'null').send({});

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('CSRF_ORIGIN_REJECTED');
  });

  it('treats a same-site but different-origin host as foreign', async () => {
    // `SameSite=Lax` would have sent the cookie here; only the origin check stops it.
    const response = await request(buildApp())
      .post('/state')
      .set('Origin', 'https://docs.fixflow.test')
      .send({});

    expect(response.status).toBe(403);
  });

  it('allows a request with no Origin and no Referer', async () => {
    // curl, the worker, and server-to-server calls look like this. They carry no
    // browser cookie an attacker could borrow, and they still need a session.
    const response = await request(buildApp()).post('/state').send({});

    expect(response.status).toBe(200);
  });

  it('falls back to Referer when Origin is absent, and allows an allowed one', async () => {
    const response = await request(buildApp())
      .post('/state')
      .set('Referer', 'https://app.fixflow.test/settings?tab=profile')
      .send({});

    expect(response.status).toBe(200);
  });

  it('refuses a foreign Referer', async () => {
    const response = await request(buildApp())
      .post('/state')
      .set('Referer', 'https://evil.example.test/phish')
      .send({});

    expect(response.status).toBe(403);
  });

  it('refuses an unparseable Referer rather than treating it as absent', async () => {
    const response = await request(buildApp())
      .post('/state')
      .set('Referer', 'https://[not-a-url')
      .send({});

    // Fail closed: a header that cannot be understood is present-but-foreign, and
    // the alternative is to wave through whatever an attacker crafts.
    expect(response.status).toBe(403);
  });

  it('normalises a trailing slash on an origin', async () => {
    const response = await request(buildApp())
      .post('/state')
      .set('Origin', 'https://app.fixflow.test/')
      .send({});

    expect(response.status).toBe(200);
  });

  it('ignores origin for safe methods', async () => {
    const response = await request(buildApp())
      .get('/state')
      .set('Origin', 'https://evil.example.test');

    // A cross-site `GET` cannot change state (no mutation route is a GET), and
    // rejecting it would break ordinary navigation and image loads.
    expect(response.status).toBe(200);
  });

  it('treats PUT, PATCH, and DELETE as unsafe', async () => {
    const app = buildApp();

    const put = await request(app)
      .put('/state')
      .set('Origin', 'https://evil.example.test')
      .send({});
    const patch = await request(app)
      .patch('/state')
      .set('Origin', 'https://evil.example.test')
      .send({});
    const del = await request(app)
      .delete('/state')
      .set('Origin', 'https://evil.example.test')
      .send({});

    // The set of unsafe methods is a denylist of *safe* ones, so a new verb that a
    // framework adds must land on the strict side by default.
    expect([put.status, patch.status, del.status]).toEqual([403, 403, 403]);
  });
});
