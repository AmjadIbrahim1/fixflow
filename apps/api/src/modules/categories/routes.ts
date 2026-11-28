import {
  createCategoryRequestSchema,
  updateCategoryRequestSchema,
  categoryListQuerySchema,
} from '@fixflow/contracts';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam, parseQuery } from '../../lib/validate.js';
import { getTenantScope } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { CategoryService } from './service.js';

const uuidParam = z.string().uuid();

export interface CategoriesRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Category management (P5-T1).
 *
 * Reading is open to any active member — a resident opening a request has to see
 * the tree they are choosing from. Writing needs `category.manage`, which is
 * configuration work, not operations work.
 *
 * There is no `DELETE`. A category that has been used is history (edgeCases E44),
 * and one that has not been used yet is disabled. Two verbs for one product
 * decision would only invite the wrong one.
 */
export function createCategoriesRouter(
  service: CategoryService,
  options: CategoriesRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('category.manage');

  router.get(
    '/categories',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(categoryListQuerySchema, req.query);
      res.status(200).json(await service.list(getTenantScope(req), query));
    }),
  );

  router.post(
    '/categories',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createCategoryRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), input));
    }),
  );

  router.patch(
    '/categories/:categoryId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const categoryId = parseParam(uuidParam, req.params['categoryId']);
      const input = parseBody(updateCategoryRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), categoryId, input));
    }),
  );

  return router;
}
