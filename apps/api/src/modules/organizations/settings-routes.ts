import { slugSchema, updateOrganizationSettingsRequestSchema } from '@fixflow/contracts';
import { Router } from 'express';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam } from '../../lib/validate.js';
import { getTenantScope } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { OrganizationSettingsService } from './settings.js';

export interface OrganizationSettingsRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * The organization's own settings, and its deletion (P10-T3).
 *
 * Every route here except the slug resolver needs `organization.manage`, which
 * the shipped roles grant only to `org_admin`. That is deliberate rather than
 * convenient: renaming the tenant, changing the timezone every SLA deadline is
 * computed from, and deleting the workspace are the only operations in the
 * product that can make the workspace itself stop existing or start lying about
 * time.
 *
 * `/resolve/:slug` is public because a redirect is what a stranger following a
 * bookmarked link asks for; it answers an id, a name, and the current slug —
 * exactly what the directory already publishes (edgeCases Q9, Q16).
 */
export function createOrganizationSettingsRouter(
  settings: OrganizationSettingsService,
  options: OrganizationSettingsRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('organization.manage');

  /**
   * Public. Registered before the tenant routes so the shape of the path is
   * obvious to a reader: two segments, no session, no tenant.
   */
  router.get(
    '/resolve/:slug',
    asyncHandler(async (req, res) => {
      const slug = parseParam(slugSchema, req.params['slug']);
      res.status(200).json(await settings.resolveSlug(slug));
    }),
  );

  router.get(
    '/:organizationId/settings',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await settings.read(getTenantScope(req)));
    }),
  );

  router.patch(
    '/:organizationId/settings',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(updateOrganizationSettingsRequestSchema, req.body ?? {});
      res.status(200).json(await settings.update(getTenantScope(req), input));
    }),
  );

  /**
   * Ends access immediately and starts the thirty-day clock (edgeCases Q17).
   *
   * `DELETE` on the tenant itself rather than `POST …/settings/delete`: what the
   * call removes is the organization, and the URL is the only place that says so
   * without a second noun.
   */
  router.delete(
    '/:organizationId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await settings.scheduleDeletion(getTenantScope(req)));
    }),
  );

  return router;
}
