import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Request, Response } from 'express';

/**
 * Reads and writes the session cookie.
 *
 * The cookie value is the session id **plus an HMAC** of that id, keyed by
 * `SESSION_SECRET`. The server-side lookup already rejects unknown ids, so this
 * is not what makes the session unforgeable — 256 random bits do that. What the
 * signature adds is that the API can reject a value it never issued *before*
 * spending a Redis round-trip, and a truncated or mangled cookie can never be
 * mistaken for a valid id by a future code path that parses instead of hashes.
 *
 * Rotating the secret therefore signs everyone out. That is the intended
 * meaning of the secret rather than a side effect: it is the one lever that
 * invalidates every cookie the product ever sent.
 *
 * Flags, and why each one is not optional:
 *   HttpOnly  — JavaScript cannot read the cookie, so an XSS bug cannot exfiltrate
 *               the session.
 *   Secure    — production only; without it the cookie travels over plain HTTP and
 *               a single http:// subresource leaks it.
 *   SameSite=Lax — the browser does not send it on a cross-site POST, which is the
 *               primary defence against CSRF. Not `Strict`, because a link from an
 *               email into the app should still arrive signed in.
 *   Path=/    — every route needs it; a narrower path would silently drop the
 *               session on some pages.
 */
export interface SessionCookieOptions {
  name: string;
  secret: string;
  /** `Secure` flag. Must be true in production. */
  secure: boolean;
  /** Cookie lifetime, matched to the session TTL so both expire together. */
  maxAgeSeconds: number;
}

export class SessionCookie {
  private readonly name: string;
  private readonly secret: string;
  private readonly secure: boolean;
  private readonly maxAgeSeconds: number;

  constructor(options: SessionCookieOptions) {
    if (options.secret.length < 32) {
      // A short secret is a guessable secret; the env schema enforces this too,
      // but a service constructed by a script must not be able to bypass it.
      throw new Error('SESSION_SECRET must be at least 32 characters');
    }

    this.name = options.name;
    this.secret = options.secret;
    this.secure = options.secure;
    this.maxAgeSeconds = options.maxAgeSeconds;
  }

  set(res: Response, sessionId: string): void {
    res.cookie(this.name, this.sign(sessionId), {
      httpOnly: true,
      secure: this.secure,
      sameSite: 'lax',
      path: '/',
      maxAge: this.maxAgeSeconds * 1000,
    });
  }

  clear(res: Response): void {
    // Same flags as `set`: a browser only drops a cookie when name, path, and
    // domain agree, so clearing with different attributes leaves it in place.
    res.clearCookie(this.name, {
      httpOnly: true,
      secure: this.secure,
      sameSite: 'lax',
      path: '/',
    });
  }

  /**
   * Returns the session id from a verified cookie, or `null`.
   *
   * Every rejection path returns `null` rather than throwing: a missing cookie
   * is the ordinary case for an anonymous request, and a tampered one is
   * indistinguishable from a stale cookie from the caller's point of view. Both
   * end at the same 401.
   */
  read(req: Request): string | null {
    const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
    const raw = cookies?.[this.name];
    if (typeof raw !== 'string' || raw === '') return null;

    const separator = raw.lastIndexOf('.');
    if (separator <= 0) return null;

    const sessionId = raw.slice(0, separator);
    const signature = raw.slice(separator + 1);

    // Compare signature against signature — not against the whole `id.sig`
    // string, which would never match and would quietly reject every cookie.
    const expected = Buffer.from(this.signatureOf(sessionId));
    const actual = Buffer.from(signature);
    // `timingSafeEqual` throws on a length mismatch, so compare lengths first;
    // the length of an HMAC is not a secret.
    if (expected.length !== actual.length) return null;
    if (!timingSafeEqual(expected, actual)) return null;

    return sessionId;
  }

  private sign(sessionId: string): string {
    return `${sessionId}.${this.signatureOf(sessionId)}`;
  }

  private signatureOf(sessionId: string): string {
    return createHmac('sha256', this.secret).update(sessionId).digest('base64url');
  }
}
