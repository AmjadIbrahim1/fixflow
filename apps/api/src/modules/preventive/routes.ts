import {
  createPreventiveScheduleRequestSchema,
  updatePreventiveScheduleRequestSchema,
} from '@fixflow/contracts';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam } from '../../lib/validate.js';
import { getTenantScope } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { PreventiveService } from './service.js';

const uuidParam = z.string().uuid();

export interface PreventiveRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Preventive schedules over HTTP (P10-T5).
 *
 * Every route needs `preventive.manage`, the read included: a schedule list is a
 * map of which risers, lifts, and generators the tenant services and how often —
 * the same class of information as the asset register, not something a resident
 * browses. The shipped roles grant it to `org_admin` and `manager`.
 *
 * There is deliberately **no run endpoint**. Generation belongs to the worker,
 * which already runs on a timer, already survives restarts, and already owns the
 * retry path. A "generate now" button would be a second entry point into the same
 * job, and the second entry point is the one that forgets the lock.
 */
export function createPreventiveRouter(
  service: PreventiveService,
  options: PreventiveRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('preventive.manage');

  router.get(
    '/preventive-schedules',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.list(getTenantScope(req)));
    }),
  );

  router.post(
    '/preventive-schedules',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createPreventiveScheduleRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), input));
    }),
  );

  router.get(
    '/preventive-schedules/:scheduleId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const scheduleId = parseParam(uuidParam, req.params['scheduleId']);
      res.status(200).json(await service.get(getTenantScope(req), scheduleId));
    }),
  );

  router.patch(
    '/preventive-schedules/:scheduleId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const scheduleId = parseParam(uuidParam, req.params['scheduleId']);
      const input = parseBody(updatePreventiveScheduleRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), scheduleId, input));
    }),
  );

  router.delete(
    '/preventive-schedules/:scheduleId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const scheduleId = parseParam(uuidParam, req.params['scheduleId']);
      await service.remove(getTenantScope(req), scheduleId);
      res.status(204).end();
    }),
  );

  return router;
}
