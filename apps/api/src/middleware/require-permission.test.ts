import { describe, expect, it, vi } from 'vitest';

import { requirePermission } from './require-permission.js';

import type { RequestAuth } from './auth-context.js';
import type { PermissionKey } from '@fixflow/shared';
import type { NextFunction, Request, Response } from 'express';

/**
 * The permission guard, on its own (P3-T9).
 *
 * The HTTP suite cannot prove this layer: `listMembers` refuses an unpermitted
 * caller too, so a broken guard would look identical from the outside. These
 * tests exercise the middleware directly, which is what makes the guarantee real
 * — a deliberate mutation of the guard (`filter(() => false)`) fails the first
 * test below and nothing else.
 */
function run(auth: RequestAuth | undefined, required: Parameters<typeof requirePermission>) {
  const req = { auth } as unknown as Request;
  const next = vi.fn();
  requirePermission(...required)(req, {} as Response, next as unknown as NextFunction);
  return next;
}

describe('requirePermission', () => {
  const caller = (permissions: string[]): RequestAuth => ({
    userId: 'user-1',
    sessionId: 'session-1',
    activeTenantId: 'tenant-1',
    tenantId: 'tenant-1',
    membershipId: 'member-1',
    permissions: new Set(permissions) as ReadonlySet<PermissionKey>,
  });

  it('refuses a caller who does not hold the permission', () => {
    const next = run(caller(['request.view_own']), ['member.manage']);

    const error = next.mock.calls[0]?.[0] as { code?: string; status?: number } | undefined;
    expect(error?.code).toBe('FORBIDDEN');
    expect(error?.status).toBe(403);
  });

  it('allows a caller who holds it', () => {
    const next = run(caller(['member.manage']), ['member.manage']);

    expect(next).toHaveBeenCalledWith();
  });

  it('requires every listed permission, not any of them', () => {
    const next = run(caller(['member.manage']), ['member.manage', 'request.assign']);

    expect((next.mock.calls[0]?.[0] as { code?: string } | undefined)?.code).toBe('FORBIDDEN');
  });

  it('refuses to guess when the tenant context was never resolved', () => {
    const next = vi.fn();
    const req = {
      auth: { userId: 'user-1', sessionId: 'session-1', activeTenantId: null },
    } as unknown as Request;

    // A handler wired without `requireTenant` is a bug, and a 500 says so; the
    // alternative — assuming anonymous — would turn the mistake into a leak.
    expect(() =>
      requirePermission('member.manage')(req, {} as Response, next as unknown as NextFunction),
    ).toThrowError(/tenant context/i);
  });

  it('refuses with 500 when nothing ran at all', () => {
    const next = vi.fn();
    const req = {} as Request;

    expect(() =>
      requirePermission('member.manage')(req, {} as Response, next as unknown as NextFunction),
    ).toThrowError(/requireTenant/i);
  });
});
