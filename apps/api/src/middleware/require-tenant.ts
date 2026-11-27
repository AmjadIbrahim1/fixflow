import { z } from 'zod';

import { asyncHandler } from '../lib/async-handler.js';
import { parseParam } from '../lib/validate.js';

import type { SessionCookie } from '../modules/auth/session-cookie.js';
import type { MembershipService } from '../modules/memberships/service.js';
import type { RequestHandler } from 'express';

const uuidParam = z.string().uuid();

export interface RequireTenantOptions {
  cookie: SessionCookie;
  /**
   * Where the tenant id comes from, when it is not the session's active one.
   * Nested routers pass the path parameter name (`organizationId`).
   */
  param?: string;
}

/**
 * Resolves the tenant this request acts in, and the caller's authority inside it.
 *
 * Order matters and is the whole point:
 *
 *   1. **Identity** comes from the session cookie. No cookie or a dead session is
 *      `401` — the request never reaches a query.
 *   2. **The tenant** comes from the path when the route is nested, otherwise
 *      from the session's active tenant. A path id is a *scope*, never a
 *      permission: it only narrows which membership row is loaded.
 *   3. **Membership** decides the rest. A stranger gets `404` (existence is not
 *      disclosed), a pending member `403 MEMBERSHIP_PENDING`, a suspended one
 *      `403 MEMBERSHIP_REJECTED` — and a member whose roles grant nothing gets a
 *      context with an empty permission set, so the next guard can refuse with
 *      `FORBIDDEN`.
 *
 * Membership is reloaded on every request. That is deliberate: a role edit, a
 * removal, or a `deny` row must take effect on the caller's next click, not after
 * a cache expires (edgeCases Q20).
 */
export function requireTenant(
  members: MembershipService,
  options: RequireTenantOptions,
): RequestHandler {
  const param = options.param;

  return asyncHandler(async (req, _res, next) => {
    const sessionId = options.cookie.read(req);

    const fromPath = param === undefined ? undefined : req.params[param];
    const tenantIdFromRequest =
      fromPath === undefined ? undefined : parseParam(uuidParam, fromPath);

    const resolved = await members.resolveTenantContext(sessionId, tenantIdFromRequest);

    req.auth = {
      userId: resolved.userId,
      sessionId: resolved.sessionId,
      activeTenantId: resolved.tenantId,
      tenantId: resolved.tenantId,
      membershipId: resolved.membershipId,
      permissions: resolved.permissions,
    };
    next();
  });
}
