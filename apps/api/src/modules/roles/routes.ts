import {
  createRoleRequestSchema,
  duplicateRoleRequestSchema,
  updateRoleRequestSchema,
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
import type { RoleService } from './service.js';

const uuidParam = z.string().uuid();

export interface RolesRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * The role editor's HTTP surface (P10-T1).
 *
 * Every route here — including the read — needs `role.manage`. Reading the matrix
 * is reading the tenant's authority model: which permission the night shift has
 * and which it is explicitly denied is not a resident's information, and a
 * "list roles" endpoint that answers any member is an invitation to enumerate
 * what the product can do.
 *
 * The consequence is deliberate: a P10-T2 approval dialog that wants to offer a
 * short role picker needs a *slim* endpoint of its own (id + name), not this one
 * widened. Widening this one is how a roster screen becomes an access-control
 * disclosure.
 */
export function createRolesRouter(service: RoleService, options: RolesRouterOptions): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('role.manage');

  /**
   * The slim role picker for an invitation or approval dialog (P10-T1 §22.6).
   *
   * A projection behind `member.manage`, not a widening of `GET …/roles`: the
   * matrix is the tenant's authority model and stays readable only by an actor
   * who may edit it. It lives in this router because the path is
   * `/roles/options`; the guard is the roster's capability, not the editor's.
   */
  router.get(
    '/roles/options',
    tenantGuard,
    requirePermission('member.manage'),
    asyncHandler(async (req, res) => {
      res
        .status(200)
        .json(
          await options.members.roleOptions(options.cookie.read(req), getTenantScope(req).tenantId),
        );
    }),
  );

  router.get(
    '/roles',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.list(getTenantScope(req)));
    }),
  );

  router.post(
    '/roles',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createRoleRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), input));
    }),
  );

  /**
   * Duplicating is a `POST` on the source rather than a `POST /roles` with a
   * `copyOf` field: the source is what the operation is about, and a copy of a
   * system role is the supported path where editing it is not (Q22).
   */
  router.post(
    '/roles/:roleId/duplicate',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const roleId = parseParam(uuidParam, req.params['roleId']);
      const input = parseBody(duplicateRoleRequestSchema, req.body ?? {});
      res.status(201).json(await service.duplicate(getTenantScope(req), roleId, input));
    }),
  );

  router.patch(
    '/roles/:roleId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const roleId = parseParam(uuidParam, req.params['roleId']);
      const input = parseBody(updateRoleRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), roleId, input));
    }),
  );

  return router;
}
