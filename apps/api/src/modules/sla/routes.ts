import {
  createSlaPolicyRequestSchema,
  updateSlaPolicyRequestSchema,
  type SlaPolicyDetailResponse,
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
import type { SlaService } from './service.js';

const uuidParam = z.string().uuid();

export interface SlaRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * The SLA engine's HTTP surface (P7-T3/T5).
 *
 * Reading which policy covers a request is operations information, so it needs the
 * same permission as reading the tenant's queue (`request.view_all`). Editing a
 * policy is configuration — an admin's job, not a dispatcher's — which is why the
 * writes sit behind `sla.manage` rather than `request.assign`.
 *
 * The overdue queue is a *dispatcher* view: it lists other people's requests, so a
 * resident never reaches it. That is enforced here rather than in the service,
 * because the service also serves the badge on a request the resident owns.
 */
export function createSlaRouter(service: SlaService, options: SlaRouterOptions): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  const viewQueue = requirePermission('request.view_all');
  const manage = requirePermission('sla.manage');

  router.get(
    '/sla/policies',
    tenantGuard,
    viewQueue,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.listPolicies(getTenantScope(req)));
    }),
  );

  router.get(
    '/sla/policies/:policyId',
    tenantGuard,
    viewQueue,
    asyncHandler(async (req, res) => {
      const policyId = parseParam(uuidParam, req.params['policyId']);
      res.status(200).json(await service.getPolicy(getTenantScope(req), policyId));
    }),
  );

  router.post(
    '/sla/policies',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createSlaPolicyRequestSchema, req.body);
      const created: SlaPolicyDetailResponse = await service.createPolicy(
        getTenantScope(req),
        input,
      );
      res.status(201).json(created);
    }),
  );

  router.post(
    '/sla/policies/:policyId/versions',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const policyId = parseParam(uuidParam, req.params['policyId']);
      const input = parseBody(updateSlaPolicyRequestSchema, req.body);
      res.status(201).json(await service.updatePolicy(getTenantScope(req), policyId, input));
    }),
  );

  router.get(
    '/sla/overdue',
    tenantGuard,
    viewQueue,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.listOverdue(getTenantScope(req), new Date()));
    }),
  );

  return router;
}
