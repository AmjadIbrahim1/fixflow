import {
  assetListQuerySchema,
  createAssetRequestSchema,
  updateAssetRequestSchema,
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
import type { AssetService } from './service.js';

const uuidParam = z.string().uuid();

export interface AssetsRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Assets over HTTP (P4-T3), mounted beside the property hierarchy.
 *
 * Reads are open to any active member — a resident opening a request has to be
 * able to pick the appliance that broke. Writes need `asset.manage`.
 */
export function createAssetsRouter(service: AssetService, options: AssetsRouterOptions): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('asset.manage');

  const scopeOf = (req: Parameters<typeof getTenantAuth>[0]): TenantScope => {
    const auth = getTenantAuth(req);
    return {
      tenantId: auth.tenantId,
      membershipId: auth.membershipId,
      permissions: auth.permissions,
    };
  };

  router.get(
    '/assets',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(assetListQuerySchema, req.query);
      res.status(200).json(await service.listAssets(scopeOf(req), query));
    }),
  );

  router.post(
    '/assets',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createAssetRequestSchema, req.body);
      res.status(201).json(await service.createAsset(scopeOf(req), input));
    }),
  );

  router.get(
    '/assets/:assetId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const assetId = parseParam(uuidParam, req.params['assetId']);
      res.status(200).json(await service.getAsset(scopeOf(req), assetId));
    }),
  );

  router.patch(
    '/assets/:assetId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const assetId = parseParam(uuidParam, req.params['assetId']);
      const input = parseBody(updateAssetRequestSchema, req.body);
      res.status(200).json(await service.updateAsset(scopeOf(req), assetId, input));
    }),
  );

  /**
   * Retiring gets its own verb rather than `PATCH { status: 'retired' }`.
   *
   * It is a one-way operational decision with its own refusal (already retired →
   * `409`), and a caller should not have to know that the way to take a lift out
   * of service is to write a field. Reactivating, if it is ever needed, gets its
   * own route and its own rule.
   */
  router.post(
    '/assets/:assetId/retire',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const assetId = parseParam(uuidParam, req.params['assetId']);
      res.status(200).json(await service.retireAsset(scopeOf(req), assetId));
    }),
  );

  router.delete(
    '/assets/:assetId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const assetId = parseParam(uuidParam, req.params['assetId']);
      await service.deleteAsset(scopeOf(req), assetId);
      res.status(204).end();
    }),
  );

  return router;
}
