import {
  assignVendorRequestSchema,
  createVendorQuoteRequestSchema,
  createVendorRequestSchema,
  decideVendorQuoteRequestSchema,
  unassignVendorRequestSchema,
  updateVendorRequestSchema,
  vendorQuoteListQuerySchema,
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
import type { VendorService } from './service.js';

const uuidParam = z.string().uuid();

export interface VendorsRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Vendors over HTTP (P10-T4).
 *
 * Two surfaces, deliberately separated by capability rather than by path alone:
 *
 *  - `/vendors/**` is the operations team's. Reading the list needs
 *    `vendor.manage` — a firm's telephone number is a business relationship, not
 *    a resident's information.
 *  - `/vendors/me/**` is the firm's own portal. It carries **no permission
 *    guard**: being linked to a vendor record is the authority, and the service
 *    resolves that link from the caller's membership. A guard here would have to
 *    invent a permission that means "you are a vendor", which the empty `vendor`
 *    role deliberately does not grant.
 *
 * Route order matters: `/vendors/quotes` and `/vendors/me/...` are registered
 * before `/vendors/:vendorId`, or "quotes" would be parsed as a uuid.
 */
export function createVendorsRouter(service: VendorService, options: VendorsRouterOptions): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  // --- the firm's own portal -------------------------------------------------

  router.get(
    '/vendors/me/work-orders',
    tenantGuard,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.myWorkOrders(getTenantScope(req)));
    }),
  );

  router.get(
    '/vendors/me/work-orders/:workOrderId',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      res.status(200).json(await service.myWorkOrder(getTenantScope(req), workOrderId));
    }),
  );

  router.get(
    '/vendors/me/quotes',
    tenantGuard,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.myQuotes(getTenantScope(req)));
    }),
  );

  router.post(
    '/vendors/me/quotes',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const input = parseBody(createVendorQuoteRequestSchema, req.body);
      res.status(201).json(await service.createMyQuote(getTenantScope(req), input));
    }),
  );

  // --- the operations team's queue -------------------------------------------

  router.get(
    '/vendors/quotes',
    tenantGuard,
    requirePermission('vendor.manage'),
    asyncHandler(async (req, res) => {
      const query = parseQuery(vendorQuoteListQuerySchema, req.query);
      res.status(200).json(await service.listQuotes(getTenantScope(req), query));
    }),
  );

  /**
   * Submitting is open to the tenant because two people may do it: the firm that
   * drafted the price, and the administrator who took it down by telephone. The
   * service decides which of them this caller is.
   */
  router.post(
    '/vendors/quotes/:quoteId/submit',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const quoteId = parseParam(uuidParam, req.params['quoteId']);
      res.status(200).json(await service.submitQuote(getTenantScope(req), quoteId));
    }),
  );

  router.post(
    '/vendors/quotes/:quoteId/decision',
    tenantGuard,
    requirePermission('quote.approve'),
    asyncHandler(async (req, res) => {
      const quoteId = parseParam(uuidParam, req.params['quoteId']);
      const input = parseBody(decideVendorQuoteRequestSchema, req.body);
      res.status(200).json(await service.decideQuote(getTenantScope(req), quoteId, input));
    }),
  );

  // --- the vendor list -------------------------------------------------------

  router.get(
    '/vendors',
    tenantGuard,
    requirePermission('vendor.manage'),
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.list(getTenantScope(req)));
    }),
  );

  router.post(
    '/vendors',
    tenantGuard,
    requirePermission('vendor.manage'),
    asyncHandler(async (req, res) => {
      const input = parseBody(createVendorRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), input));
    }),
  );

  router.post(
    '/vendors/:vendorId/quotes',
    tenantGuard,
    requirePermission('vendor.manage'),
    asyncHandler(async (req, res) => {
      const vendorId = parseParam(uuidParam, req.params['vendorId']);
      const input = parseBody(createVendorQuoteRequestSchema, req.body);
      res.status(201).json(await service.createQuote(getTenantScope(req), vendorId, input));
    }),
  );

  router.patch(
    '/vendors/:vendorId',
    tenantGuard,
    requirePermission('vendor.manage'),
    asyncHandler(async (req, res) => {
      const vendorId = parseParam(uuidParam, req.params['vendorId']);
      const input = parseBody(updateVendorRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), vendorId, input));
    }),
  );

  router.delete(
    '/vendors/:vendorId',
    tenantGuard,
    requirePermission('vendor.manage'),
    asyncHandler(async (req, res) => {
      const vendorId = parseParam(uuidParam, req.params['vendorId']);
      await service.remove(getTenantScope(req), vendorId);
      res.status(204).end();
    }),
  );

  // --- handing a work order to a firm ---------------------------------------

  router.post(
    '/work-orders/:workOrderId/vendor',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(assignVendorRequestSchema, req.body);
      res.status(201).json(await service.assign(getTenantScope(req), workOrderId, input));
    }),
  );

  router.post(
    '/work-orders/:workOrderId/vendor/unassign',
    tenantGuard,
    requirePermission('request.assign'),
    asyncHandler(async (req, res) => {
      const workOrderId = parseParam(uuidParam, req.params['workOrderId']);
      const input = parseBody(unassignVendorRequestSchema, req.body);
      res.status(200).json(await service.unassign(getTenantScope(req), workOrderId, input));
    }),
  );

  return router;
}
