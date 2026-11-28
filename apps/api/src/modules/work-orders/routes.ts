import {
  assignWorkOrderRequestSchema,
  createWorkLogRequestSchema,
  createWorkOrderRequestSchema,
  createWorkOrderTaskRequestSchema,
  unassignWorkOrderRequestSchema,
  updateWorkOrderRequestSchema,
  updateWorkOrderTaskRequestSchema,
  workOrderListQuerySchema,
  workOrderStatusRequestSchema,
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
import type { WorkOrderService } from './service.js';

const uuidParam = z.string().uuid();

export interface WorkOrderRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Work orders over HTTP (P6-T3).
 *
 * Reading is scoped by the service: a dispatcher sees the board, a technician
 * sees the orders they hold. Writing separates two capabilities that are easy to
 * conflate:
 *
 *  - **Dispatching** (create, edit, assign, unassign) needs `request.assign` —
 *    deciding who does the work.
 *  - **Working** (start, pause, finish, tick a checklist line, log time) needs the
 *    work-order grants a technician role carries.
 *
 * A route guard is not the whole check: the service still refuses a technician
 * who is not assigned to the order, with `404` rather than `403`.
 */
export function createWorkOrderRouter(
  service: WorkOrderService,
  options: WorkOrderRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  router.get(
    '/work-orders',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(workOrderListQuerySchema, req.query);
      res.status(200).json(await service.list(getTenantScope(req), query));
    }),
  );

  // The technician's own queue. Separate path because it is a different question
  // — "what do I do next?" — and it must not depend on a client-sent flag.
  router.get(
    '/me/work-orders',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(workOrderListQuerySchema, req.query);
      res.status(200).json(await service.listMine(getTenantScope(req), query));
    }),
  );

  router.post(
    '/maintenance-requests/:requestId/work-orders',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const requestId = parseParam(uuidParam, req.params['requestId']);
      const input = parseBody(createWorkOrderRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), requestId, input));
    }),
  );

  router.get(
    '/work-orders/:workOrderId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      res.status(200).json(await service.get(getTenantScope(req), workOrderId));
    }),
  );

  router.patch(
    '/work-orders/:workOrderId',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(updateWorkOrderRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), workOrderId, input));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/assign',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(assignWorkOrderRequestSchema, req.body);
      res.status(200).json(await service.assign(getTenantScope(req), workOrderId, input));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/unassign',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(unassignWorkOrderRequestSchema, req.body);
      res.status(200).json(await service.unassign(getTenantScope(req), workOrderId, input));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/auto-assign',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      res.status(200).json(await service.autoAssign(getTenantScope(req), workOrderId));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/status',
    tenantGuard,
    requirePermission('workorder.update_status'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(workOrderStatusRequestSchema, req.body);
      res.status(200).json(await service.setStatus(getTenantScope(req), workOrderId, input));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/tasks',
    tenantGuard,
    requirePermission('workorder.update_status'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(createWorkOrderTaskRequestSchema, req.body);
      res.status(201).json(await service.addTask(getTenantScope(req), workOrderId, input));
    }),
  );

  router.patch(
    '/work-orders/:workOrderId/tasks/:taskId',
    tenantGuard,
    requirePermission('workorder.update_status'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const taskId = parseParam(uuidParam, req.params['taskId']);
      const input = parseBody(updateWorkOrderTaskRequestSchema, req.body);
      res
        .status(200)
        .json(await service.updateTask(getTenantScope(req), workOrderId, taskId, input));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/logs',
    tenantGuard,
    requirePermission('workorder.log'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(createWorkLogRequestSchema, req.body);
      res.status(201).json(await service.addLog(getTenantScope(req), workOrderId, input));
    }),
  );

  return router;
}
