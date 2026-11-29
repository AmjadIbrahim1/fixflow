import { createApiClient } from './api';

/**
 * The app's single HTTP client.
 *
 * `baseUrl` is `/api/v1` — same origin, always. In development Vite proxies it to
 * the API; in production the web host rewrites it. That is what keeps the session
 * cookie first-party, so `SameSite=Lax` still works without a custom domain
 * (ruling R13).
 *
 * ## The 401 handler
 *
 * A 401 is not one event. From `/auth/me` it is the normal answer for a visitor,
 * and redirecting on it would log people out of the public landing page; from any
 * other endpoint it means the session ended while a screen was open. Before this
 * handler existed, that second case left every panel erroring until a manual
 * reload, because `onUnauthorized` had no supplier — the option was plumbed through
 * and never passed.
 *
 * The redirect is a full navigation rather than a router call: the memory cache of
 * one tenant's data must not survive into the next session, and a reload is the
 * cheapest way to guarantee that.
 */
const PRE_SESSION_ENDPOINTS = [
  '/auth/me',
  '/auth/login',
  '/auth/register',
  '/auth/verify-email',
  '/auth/forgot-password',
  '/auth/reset-password',
];

/**
 * Whether a 401 from `path` means "the session ended under a signed-in screen".
 *
 * Exported because it is the whole decision, and testing it directly is more
 * honest than asserting that a mocked `window.location.assign` was called.
 */
export function shouldRedirectOn401(path: string): boolean {
  return !PRE_SESSION_ENDPOINTS.some(
    (endpoint) => path === endpoint || path.startsWith(`${endpoint}?`),
  );
}

export const api = createApiClient({
  baseUrl: '/api/v1',
  onUnauthorized: (path) => {
    if (!shouldRedirectOn401(path)) return;
    if (typeof window === 'undefined') return;
    // Already there: a second navigation would loop.
    if (window.location.pathname.startsWith('/login')) return;

    const next = `${window.location.pathname}${window.location.search}`;
    window.location.assign(`/login?next=${encodeURIComponent(next)}`);
  },
});
