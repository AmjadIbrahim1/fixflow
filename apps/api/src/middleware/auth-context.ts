import { AppError, type PermissionKey } from '@fixflow/shared';

import type { TenantScope } from '../lib/tenant-scope.js';
import type { Request } from 'express';

/**
 * What the guards attach to a request.
 *
 * Two stages, one shape. `requireTenant` fills everything; a route that only
 * needs identity (none today — every identity-only route resolves the session in
 * its service, because it needs the session row anyway) would stop at the first
 * four fields.
 *
 * `activeTenantId` is the tenant the *session* last acted in. `tenantId` is the
 * tenant this *request* is scoped to, resolved from the membership row — they can
 * differ, and when they do, `tenantId` is the one that matters.
 */
export interface RequestAuth {
  userId: string;
  sessionId: string;
  activeTenantId: string | null;
  tenantId?: string;
  membershipId?: string;
  permissions?: ReadonlySet<PermissionKey>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: RequestAuth;
    }
  }
}

/**
 * The caller a guard has already established.
 *
 * Throws rather than defaulting: a handler reached without `requireTenant` in
 * front of it is a wiring bug, and a 500 with a specific message is the honest
 * answer. Defaulting to "anonymous" would quietly turn an authorisation mistake
 * into a data leak.
 */
export function getAuth(req: Request): RequestAuth {
  const auth = req.auth;
  if (auth === undefined) {
    throw new AppError(
      'INTERNAL_ERROR',
      500,
      'This route requires the tenant guard (requireTenant) before its handler.',
    );
  }
  return auth;
}

/**
 * The caller's tenant context, which only `requireTenant` can have established.
 *
 * Separate from `getAuth` so `requirePermission` cannot be satisfied by a request
 * that never resolved a tenant.
 */
export function getTenantAuth(req: Request): RequestAuth & {
  tenantId: string;
  membershipId: string;
  permissions: ReadonlySet<PermissionKey>;
} {
  const auth = getAuth(req);
  if (
    auth.tenantId === undefined ||
    auth.membershipId === undefined ||
    auth.permissions === undefined
  ) {
    throw new AppError(
      'INTERNAL_ERROR',
      500,
      'This route requires a resolved tenant context before its handler.',
    );
  }
  return auth as RequestAuth & {
    tenantId: string;
    membershipId: string;
    permissions: ReadonlySet<PermissionKey>;
  };
}

/**
 * The tenant context handed to a service.
 *
 * Exists so the two facts a service needs cannot drift apart: the resolved
 * `tenantId` and the permission set that was computed from the *same* membership
 * row. Every tenant router builds its scope here rather than re-listing the three
 * fields, because a second copy of that mapping is a second place to forget
 * `permissions` — and a service that receives an empty set by accident denies
 * everything, which looks like a permissions bug for an hour.
 */
export function getTenantScope(req: Request): TenantScope {
  const auth = getTenantAuth(req);
  return {
    tenantId: auth.tenantId,
    membershipId: auth.membershipId,
    permissions: auth.permissions,
  };
}
