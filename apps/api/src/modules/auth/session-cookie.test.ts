import { createHmac } from 'node:crypto';

import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { SessionCookie, type SessionCookieOptions } from './session-cookie.js';

/**
 * The cookie is the only part of the session a client can touch, so the tests are
 * about what a browser is allowed to do with it: store it under the right flags,
 * read it back, and — for anything the server did not sign — be ignored.
 *
 * Exercised through Express rather than a mocked `Response`, because the flags on
 * the wire (`Set-Cookie`) are the actual contract; asserting on the options
 * object would pass even if `res.cookie` were called with the wrong keys.
 */
const SECRET = 'session-secret-for-tests-at-least-32-chars';

function buildApp(cookie: SessionCookie): Express {
  const app = express();
  app.use(cookieParser());

  app.get('/set', (_req, res) => {
    cookie.set(res, 'session-1');
    res.status(204).end();
  });
  app.get('/read', (req, res) => {
    res.json({ sessionId: cookie.read(req) });
  });
  app.get('/clear', (_req, res) => {
    cookie.clear(res);
    res.status(204).end();
  });

  return app;
}

function buildCookie(overrides: Partial<SessionCookieOptions> = {}) {
  return new SessionCookie({
    name: 'ff_session',
    secret: SECRET,
    secure: false,
    maxAgeSeconds: 7 * 24 * 60 * 60,
    ...overrides,
  });
}

describe('SessionCookie', () => {
  it('writes an HttpOnly, SameSite=Lax cookie with the session id and a signature', async () => {
    const response = await request(buildApp(buildCookie())).get('/set');

    const header = response.headers['set-cookie']?.[0] ?? '';
    expect(header).toContain('ff_session=');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
    expect(header).toContain('Max-Age=604800');
    // The value is `<id>.<sig>`, not the bare id: a value the server did not
    // issue cannot be mistaken for one it did.
    const value = decodeURIComponent(header.split(';')[0]?.slice('ff_session='.length) ?? '');
    expect(value).toMatch(/^session-1\.[A-Za-z0-9_-]{43}$/);
  });

  it('sets Secure only when asked', async () => {
    const insecure = await request(buildApp(buildCookie())).get('/set');
    expect(insecure.headers['set-cookie']?.[0]).not.toContain('Secure');

    const secure = await request(buildApp(buildCookie({ secure: true }))).get('/set');
    expect(secure.headers['set-cookie']?.[0]).toContain('Secure');
  });

  it('reads back the id it wrote', async () => {
    const app = buildApp(buildCookie());
    const set = await request(app).get('/set');
    const cookie = set.headers['set-cookie']?.[0]?.split(';')[0] ?? '';

    const response = await request(app).get('/read').set('Cookie', cookie);

    expect(response.body).toEqual({ sessionId: 'session-1' });
  });

  it('returns null when no cookie was sent', async () => {
    const response = await request(buildApp(buildCookie())).get('/read');

    expect(response.body).toEqual({ sessionId: null });
  });

  it('returns null for a value with no signature', async () => {
    const response = await request(buildApp(buildCookie()))
      .get('/read')
      .set('Cookie', 'ff_session=session-1');

    expect(response.body).toEqual({ sessionId: null });
  });

  it('returns null when the signature was tampered with', async () => {
    const response = await request(buildApp(buildCookie()))
      .get('/read')
      .set('Cookie', 'ff_session=session-1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');

    expect(response.body).toEqual({ sessionId: null });
  });

  it('returns null when the id was swapped but the signature kept', async () => {
    const app = buildApp(buildCookie());
    const set = await request(app).get('/set');
    const original = set.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
    const signature = original.split('.').at(-1) ?? '';

    const response = await request(app)
      .get('/read')
      .set('Cookie', `ff_session=session-2.${signature}`);

    // This is the attack the HMAC stops: re-pointing a valid signature at a
    // different session id.
    expect(response.body).toEqual({ sessionId: null });
  });

  it('returns null when the signature belongs to a different secret', async () => {
    const other = buildCookie({ secret: 'a-completely-different-secret-of-length-32' });
    const set = await request(buildApp(other)).get('/set');
    const cookie = set.headers['set-cookie']?.[0]?.split(';')[0] ?? '';

    // Rotating `SESSION_SECRET` must invalidate every cookie ever issued.
    const response = await request(buildApp(buildCookie())).get('/read').set('Cookie', cookie);

    expect(response.body).toEqual({ sessionId: null });
  });

  it('accepts any well-signed id — rejecting unknown sessions is the store`s job', async () => {
    const cookie = buildCookie();
    const signature = createHmac('sha256', SECRET).update('never-issued').digest('base64url');

    const response = await request(buildApp(cookie))
      .get('/read')
      .set('Cookie', `ff_session=${encodeURIComponent(`never-issued.${signature}`)}`);

    // Documented boundary: the signature proves origin, not existence. The
    // Redis lookup is what turns an unknown id into a 401.
    expect(response.body).toEqual({ sessionId: 'never-issued' });
  });

  it('clears with the same flags, so the browser actually drops it', async () => {
    const response = await request(buildApp(buildCookie())).get('/clear');

    const header = response.headers['set-cookie']?.[0] ?? '';
    expect(header).toContain('ff_session=;');
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Path=/');
    expect(header).toContain('Expires=Thu, 01 Jan 1970');
  });

  it('refuses to be constructed with a guessable secret', () => {
    // Enforced here as well as in the env schema: a script that builds the cookie
    // directly must not be able to skip the check.
    expect(() => buildCookie({ secret: 'too-short' })).toThrow(/at least 32/);
  });
});
