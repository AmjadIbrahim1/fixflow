import { describe, expect, it } from 'vitest';

import { shouldRedirectOn401 } from './http';

/**
 * Session expiry (2026-11-29 audit).
 *
 * `onUnauthorized` was plumbed through the client and never supplied, so a session
 * that ended mid-session left every open screen erroring until a manual reload.
 * The distinction that makes a global handler safe is the one tested here: a 401
 * from the pre-session endpoints is an *answer*, not an expiry.
 */
describe('shouldRedirectOn401', () => {
  it('treats a 401 from the session probe as "nobody is signed in"', () => {
    // The guard turns this into a public page; redirecting would fight it.
    expect(shouldRedirectOn401('/auth/me')).toBe(false);
    expect(shouldRedirectOn401('/auth/me?x=1')).toBe(false);
  });

  it('treats the sign-in and recovery calls as pre-session', () => {
    for (const path of [
      '/auth/login',
      '/auth/register',
      '/auth/verify-email',
      '/auth/forgot-password',
      '/auth/reset-password',
    ]) {
      expect(shouldRedirectOn401(path), path).toBe(false);
    }
  });

  it('redirects when a signed-in screen loses its session', () => {
    for (const path of [
      '/organizations/abc/maintenance-requests',
      '/memberships/me',
      '/organizations/abc/sla/overdue',
    ]) {
      expect(shouldRedirectOn401(path), path).toBe(true);
    }
  });

  it('does not mistake a prefix match for a pre-session endpoint', () => {
    // `/auth/me` must not swallow `/auth/me/anything-else`-shaped domain routes…
    expect(shouldRedirectOn401('/auth/me/settings')).toBe(true);
    // …while a query string on the exact endpoint stays pre-session.
    expect(shouldRedirectOn401('/auth/login?next=%2Fapp')).toBe(false);
  });
});
