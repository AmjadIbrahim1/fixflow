import {
  addCommentRequestSchema,
  cancelRequestRequestSchema,
  createRequestRequestSchema,
  feedQuerySchema,
  reopenRequestRequestSchema,
  relatedRequestRequestSchema,
  requestListQuerySchema,
  updateRequestRequestSchema,
  updateRequestStatusRequestSchema,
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
import type { ActivityService } from './activity.js';
import type { CommentService } from './comments.js';
import type { MaintenanceService } from './service.js';

const uuidParam = z.string().uuid();

export interface MaintenanceRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Maintenance requests over HTTP (P5-T3).
 *
 * Reading is membership-scoped rather than permission-scoped: the *service* applies
 * `request.view_all` to decide between "the tenant's queue" and "your own rows",
 * so a resident with no permissions still sees their own request and nothing else.
 * Writing has three doors with three different questions:
 *
 *  - `POST /` needs `request.create` — raising an issue.
 *  - `PATCH /:id` needs no extra permission: the service already proved the caller
 *    may see the row, and editing it is the same act as writing it.
 *  - `cancel` and `reopen` need `request.cancel`, because both change the state of
 *    somebody else's work; the status machine then adds the actor rule on top.
 */
export function createMaintenanceRouter(
  service: MaintenanceService,
  comments: CommentService,
  activity: ActivityService,
  options: MaintenanceRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  router.get(
    '/maintenance-requests',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(requestListQuerySchema, req.query);
      res.status(200).json(await service.list(getTenantScope(req), query));
    }),
  );

  router.post(
    '/maintenance-requests',
    tenantGuard,
    requirePermission('request.create'),
    asyncHandler(async (req, res) => {
      const input = parseBody(createRequestRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), input));
    }),
  );

  router.get(
    '/maintenance-requests/:requestId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      res.status(200).json(await service.get(getTenantScope(req), requestId));
    }),
  );

  router.patch(
    '/maintenance-requests/:requestId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(updateRequestRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), requestId, input));
    }),
  );

  /**
   * The generic status door (P6-T6).
   *
   * Guarded by `request.assign` because this is the dispatcher's move: a board
   * drag says "this work is now assigned / in progress / resolved". A resident's
   * own moves stay on `cancel` and `reopen`, which is also why the contract omits
   * `cancelled` here.
   */
  router.post(
    '/maintenance-requests/:requestId/status',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(updateRequestStatusRequestSchema, req.body);
      res.status(200).json(await service.setStatus(getTenantScope(req), requestId, input));
    }),
  );

  router.post(
    '/maintenance-requests/:requestId/cancel',
    tenantGuard,
    requirePermission('request.cancel'),
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(cancelRequestRequestSchema, req.body);
      res.status(200).json(await service.cancel(getTenantScope(req), requestId, input));
    }),
  );

  router.post(
    '/maintenance-requests/:requestId/reopen',
    tenantGuard,
    requirePermission('request.cancel'),
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(reopenRequestRequestSchema, req.body);
      res.status(200).json(await service.reopen(getTenantScope(req), requestId, input));
    }),
  );

  router.post(
    '/maintenance-requests/:requestId/related',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(relatedRequestRequestSchema, req.body);
      res.status(200).json(await service.addRelated(getTenantScope(req), requestId, input));
    }),
  );

  // --- Comments and the timeline (P5-T5) -------------------------------------

  router.get(
    '/maintenance-requests/:requestId/comments',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const query = parseQuery(feedQuerySchema, req.query);
      res.status(200).json(await comments.list(getTenantScope(req), requestId, query));
    }),
  );

  router.post(
    '/maintenance-requests/:requestId/comments',
    tenantGuard,
    requirePermission('request.create'),
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(addCommentRequestSchema, req.body);
      res.status(201).json(await comments.add(getTenantScope(req), requestId, input));
    }),
  );

  router.get(
    '/maintenance-requests/:requestId/activity',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const query = parseQuery(feedQuerySchema, req.query);
      res.status(200).json(await activity.list(getTenantScope(req), requestId, query));
    }),
  );

  return router;
}
