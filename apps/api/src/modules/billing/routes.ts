import {
  createInvoiceRequestSchema,
  invoiceListQuerySchema,
  issueInvoiceRequestSchema,
  recordPaymentRequestSchema,
  updateInvoiceRequestSchema,
  voidInvoiceRequestSchema,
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
import type { BillingService } from './service.js';

const uuidParam = z.string().uuid();
const FILENAME_HEADER = 'Content-Disposition';

export interface BillingRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * Billing over HTTP (P11-T2).
 *
 * One permission guards every route, the reads included: a bill names the job,
 * the customer's property, the amount, and the receipts. That is the same class
 * of information as the vendor price list, not something a resident browses.
 *
 * There is deliberately **no DELETE and no general PATCH after issue**:
 *
 *  - a draft is edited through `PATCH`, which the service refuses once the
 *    invoice is issued;
 *  - an issued invoice is corrected by `void` (with a reason) and a replacement;
 *  - a recorded payment is evidence and has no update or delete route.
 *
 * The PDF route serves the stored issue snapshot. It is a GET because it has no
 * side effect and a download link must work with the session cookie.
 */
export function createBillingRouter(
  service: BillingService,
  options: BillingRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });
  const manage = requirePermission('invoice.manage');

  router.get(
    '/invoices',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const query = parseQuery(invoiceListQuerySchema, req.query);
      res.status(200).json(await service.list(getTenantScope(req), query));
    }),
  );

  router.post(
    '/invoices',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const input = parseBody(createInvoiceRequestSchema, req.body);
      res.status(201).json(await service.create(getTenantScope(req), input));
    }),
  );

  router.get(
    '/invoices/:invoiceId/pdf',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const invoiceId = parseParam(uuidParam, req.params['invoiceId']);
      const file = await service.pdf(getTenantScope(req), invoiceId);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(FILENAME_HEADER, `attachment; filename="${file.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).end(Buffer.from(file.body));
    }),
  );

  router.get(
    '/invoices/:invoiceId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const invoiceId = parseParam(uuidParam, req.params['invoiceId']);
      res.status(200).json(await service.get(getTenantScope(req), invoiceId));
    }),
  );

  router.patch(
    '/invoices/:invoiceId',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const invoiceId = parseParam(uuidParam, req.params['invoiceId']);
      const input = parseBody(updateInvoiceRequestSchema, req.body);
      res.status(200).json(await service.update(getTenantScope(req), invoiceId, input));
    }),
  );

  router.post(
    '/invoices/:invoiceId/issue',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const invoiceId = parseParam(uuidParam, req.params['invoiceId']);
      const input = parseBody(issueInvoiceRequestSchema, req.body);
      res.status(200).json(await service.issue(getTenantScope(req), invoiceId, input));
    }),
  );

  router.post(
    '/invoices/:invoiceId/payments',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const invoiceId = parseParam(uuidParam, req.params['invoiceId']);
      const input = parseBody(recordPaymentRequestSchema, req.body);
      res.status(201).json(await service.recordPayment(getTenantScope(req), invoiceId, input));
    }),
  );

  router.post(
    '/invoices/:invoiceId/void',
    tenantGuard,
    manage,
    asyncHandler(async (req, res) => {
      const invoiceId = parseParam(uuidParam, req.params['invoiceId']);
      const input = parseBody(voidInvoiceRequestSchema, req.body);
      res.status(200).json(await service.void(getTenantScope(req), invoiceId, input));
    }),
  );

  return router;
}
