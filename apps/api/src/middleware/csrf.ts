import { AppError } from '@fixflow/shared';

import type { RequestHandler } from 'express';

/**
 * Methods that a cross-site attacker cannot make the browser send with a JSON
 * body and a session cookie, and that do not change state. Everything else is
 * treated as unsafe.
 */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Rejects state-changing requests that come from an origin we did not allow.
 *
 * ## Why a header check is the whole CSRF defence
 *
 * `SameSite=Lax` already stops the session cookie from travelling on a
 * cross-site `POST`, which covers the classic attack. It is not enough on its
 * own, because:
 *
 * - `SameSite` is a browser feature. An API is also called by scripts, mobile
 *   clients, and older browsers that ignore it.
 * - `Lax` still sends the cookie on top-level `GET` navigations, so any unsafe
 *   action reachable by `GET` would be exposed. (The remedy is also to keep
 *   mutations off `GET`, which every route here does.)
 * - A sibling subdomain is "same-site" but not "same-origin", so a compromised
 *   `docs.example.com` could post to `api.example.com` with the cookie attached.
 *
 * `Origin` is set by the browser and cannot be forged by page script, which makes
 * it a trustworthy answer to "which page sent this?". A per-request token would
 * add a second secret to store and rotate without covering a case this misses.
 *
 * ## The one deliberate hole
 *
 * A request with **no** `Origin` and no `Referer` is allowed through. Those come
 * from non-browser clients — curl, the worker, integration tests, and server-to-
 * server calls — which cannot be tricked into sending an attacker's cookie. They
 * still need a valid session cookie to do anything, so the hole grants nothing.
 * In a browser the headers are always present on unsafe methods, and
 * `Origin: null` (sandboxed iframe, `file://`) is present-but-disallowed, so it is
 * rejected like any other foreign origin.
 */
export function originGuard(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins.map((origin) => origin.replace(/\/+$/, '')));

  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    const origin = sourceOrigin(req.get('origin') ?? req.get('referer'));
    if (origin === null) {
      next();
      return;
    }

    if (allowed.has(origin)) {
      next();
      return;
    }

    next(
      new AppError(
        'CSRF_ORIGIN_REJECTED',
        403,
        'تم رفض الطلب لأنه صادر من مصدر غير مسموح به.',
      ),
    );
  };
}

/**
 * Normalises a request's provenance to a bare origin, or `null` when the request
 * carried none.
 *
 * `Referer` is a full URL, and browsers that omit `Origin` still send it, so it
 * is used as the fallback. An unparseable value is treated as "present but
 * foreign" (`''`), never as absent — a malformed header must fail closed.
 */
function sourceOrigin(header: string | undefined): string | null {
  if (header === undefined || header === '') return null;

  // `Origin` is already bare ("https://app.example"), but may carry a trailing
  // slash in hand-written clients; `Referer` needs parsing.
  if (header.startsWith('http://') || header.startsWith('https://')) {
    try {
      return new URL(header).origin;
    } catch {
      return '';
    }
  }

  return header.replace(/\/+$/, '');
}
