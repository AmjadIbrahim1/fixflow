import { Router } from 'express';

import { asyncHandler } from '../../lib/async-handler.js';
import { getTenantScope } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { DashboardService } from './dashboard.js';

/**
 * Reports over HTTP (P9-T1).
 *
 * The dashboard is operations data: it names other people's requests, counts work
 * that is late, and ranks technicians by load. `report.view` is the permission the
 * catalogue already reserves for exactly that, so a resident never reaches it —
 * the tenant guard runs first (identity, membership, tenant), then the permission
 * guard refuses.
 */
export interface ReportsRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

export function createReportsRouter(
  service: DashboardService,
  options: ReportsRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  router.get(
    '/dashboard',
    tenantGuard,
    requirePermission('report.view'),
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.get(getTenantScope(req)));
    }),
  );

  return router;
}
