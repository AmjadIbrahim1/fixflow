import {
  addUnitMemberRequestSchema,
  createBuildingRequestSchema,
  createPropertyRequestSchema,
  createUnitRequestSchema,
  propertyListQuerySchema,
  updateBuildingRequestSchema,
  updatePropertyRequestSchema,
  updateUnitRequestSchema,
} from '@fixflow/contracts';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam, parseQuery } from '../../lib/validate.js';
import { getTenantAuth } from '../../middleware/auth-context.js';
import { requirePermission } from '../../middleware/require-permission.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { TenantScope } from '../../lib/cursor.js';
import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { PropertyService } from './service.js';
import type { Request } from 'express';

const uuidParam = z.string().uuid();

export interface PropertiesRouterOptions {
  cookie: SessionCookie;
  /** The guard resolves the caller's membership in the tenant in the path. */
  members: MembershipService;
}

/**
 * The property hierarchy over HTTP (P4-T2).
 *
 * One router mounted at `/organizations/:organizationId`, rather than a nest of
 * routers per resource. The paths still read as a hierarchy (`/properties/:id`,
 * `/buildings/:id/units`), but every route stands in exactly one place, and the
 * tenant guard is applied the same way to all of them — a nested router would
 * repeat that wiring per level and eventually get one of them wrong.
 *
 * Reading needs membership only: a resident has to be able to see where they
 * live. Writing needs `property.manage`, checked by the middleware so the HTTP
 * contract is explicit, and by the service where a rule is not a plain
 * permission (`includeDeleted`).
 */
export function createPropertiesRouter(
  service: PropertyService,
  options: PropertiesRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('property.manage');

  /** The resolved tenant context, which the guard has already established. */
  const scopeOf = (req: Request): TenantScope => {
    const auth = getTenantAuth(req);
    return {
      tenantId: auth.tenantId,
      membershipId: auth.membershipId,
      permissions: auth.permissions,
    };
  };

  // ---------------------------------------------------------------------------
  // Properties
  // ---------------------------------------------------------------------------

  router.get(
    '/properties',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(propertyListQuerySchema, req.query);
      res.status(200).json(await service.listProperties(scopeOf(req), query));
    }),
  );

  router.post(
    '/properties',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createPropertyRequestSchema, req.body);
      res.status(201).json(await service.createProperty(scopeOf(req), input));
    }),
  );

  router.get(
    '/properties/:propertyId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const propertyId = parseParam(uuidParam, req.params['propertyId']);
      res.status(200).json(await service.getProperty(scopeOf(req), propertyId));
    }),
  );

  router.patch(
    '/properties/:propertyId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const propertyId = parseParam(uuidParam, req.params['propertyId']);
      const input = parseBody(updatePropertyRequestSchema, req.body);
      res.status(200).json(await service.updateProperty(scopeOf(req), propertyId, input));
    }),
  );

  router.delete(
    '/properties/:propertyId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const propertyId = parseParam(uuidParam, req.params['propertyId']);
      await service.deleteProperty(scopeOf(req), propertyId);
      res.status(204).end();
    }),
  );

  router.post(
    '/properties/:propertyId/restore',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const propertyId = parseParam(uuidParam, req.params['propertyId']);
      res.status(200).json(await service.restoreProperty(scopeOf(req), propertyId));
    }),
  );

  // ---------------------------------------------------------------------------
  // Buildings
  // ---------------------------------------------------------------------------

  router.get(
    '/properties/:propertyId/buildings',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const propertyId = parseParam(uuidParam, req.params['propertyId']);
      res.status(200).json(await service.listBuildings(scopeOf(req), propertyId));
    }),
  );

  router.post(
    '/properties/:propertyId/buildings',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const propertyId = parseParam(uuidParam, req.params['propertyId']);
      const input = parseBody(createBuildingRequestSchema, req.body);
      res.status(201).json(await service.createBuilding(scopeOf(req), propertyId, input));
    }),
  );

  router.patch(
    '/buildings/:buildingId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const buildingId = parseParam(uuidParam, req.params['buildingId']);
      const input = parseBody(updateBuildingRequestSchema, req.body);
      res.status(200).json(await service.updateBuilding(scopeOf(req), buildingId, input));
    }),
  );

  router.delete(
    '/buildings/:buildingId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const buildingId = parseParam(uuidParam, req.params['buildingId']);
      await service.deleteBuilding(scopeOf(req), buildingId);
      res.status(204).end();
    }),
  );

  // ---------------------------------------------------------------------------
  // Units
  // ---------------------------------------------------------------------------

  router.get(
    '/buildings/:buildingId/units',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const buildingId = parseParam(uuidParam, req.params['buildingId']);
      res.status(200).json(await service.listUnits(scopeOf(req), buildingId));
    }),
  );

  router.post(
    '/buildings/:buildingId/units',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const buildingId = parseParam(uuidParam, req.params['buildingId']);
      const input = parseBody(createUnitRequestSchema, req.body);
      res.status(201).json(await service.createUnit(scopeOf(req), buildingId, input));
    }),
  );

  router.get(
    '/units/:unitId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const unitId = parseParam(uuidParam, req.params['unitId']);
      res.status(200).json(await service.getUnit(scopeOf(req), unitId));
    }),
  );

  router.patch(
    '/units/:unitId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const unitId = parseParam(uuidParam, req.params['unitId']);
      const input = parseBody(updateUnitRequestSchema, req.body);
      res.status(200).json(await service.updateUnit(scopeOf(req), unitId, input));
    }),
  );

  router.delete(
    '/units/:unitId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const unitId = parseParam(uuidParam, req.params['unitId']);
      await service.deleteUnit(scopeOf(req), unitId);
      res.status(204).end();
    }),
  );

  router.post(
    '/units/:unitId/members',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const unitId = parseParam(uuidParam, req.params['unitId']);
      const input = parseBody(addUnitMemberRequestSchema, req.body);
      res.status(201).json(await service.addUnitMember(scopeOf(req), unitId, input));
    }),
  );

  router.delete(
    '/units/:unitId/members/:unitMemberId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const unitId = parseParam(uuidParam, req.params['unitId']);
      const unitMemberId = parseParam(uuidParam, req.params['unitMemberId']);
      await service.removeUnitMember(scopeOf(req), unitId, unitMemberId);
      res.status(204).end();
    }),
  );

  return router;
}
