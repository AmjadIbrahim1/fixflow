import { AppError, type PermissionKey } from '@fixflow/shared';

import { getTenantAuth } from './auth-context.js';

import type { RequestHandler } from 'express';

/**
 * Refuses the request unless the caller holds every listed permission.
 *
 * Runs *after* `requireTenant`, and holds no state of its own: the permission set
 * is the one resolved for this request, so a role edit or a new `deny` row takes
 * effect immediately (edgeCases Q20). There is deliberately no cache here — the
 * cost is a handful of rows per request, and the alternative is an authorisation
 * decision that outlives the decision that granted it.
 *
 * All permissions are required, not any: a route that needs several is a route
 * that must not run with half of them.
 */
export function requirePermission(...required: PermissionKey[]): RequestHandler {
  return (req, _res, next) => {
    const auth = getTenantAuth(req);

    const missing = required.filter((permission) => !auth.permissions.has(permission));
    if (missing.length > 0) {
      // One generic message: which capability is missing is a hint about the
      // permission model, and the caller already knows what they tried to do.
      next(new AppError('FORBIDDEN', 403, 'لا تملك الصلاحية اللازمة لهذا الإجراء.'));
      return;
    }

    next();
  };
}
