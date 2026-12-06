import {
  assignVendorRequestSchema,
  createVendorQuoteRequestSchema,
  createVendorRequestSchema,
  decideVendorQuoteRequestSchema,
  unassignVendorRequestSchema,
  updateVendorRequestSchema,
  vendorAssignmentResponseSchema,
  vendorListResponseSchema,
  vendorQuoteListQuerySchema,
  vendorQuoteListResponseSchema,
  vendorQuoteResponseSchema,
  vendorResponseSchema,
  vendorWorkOrderDetailResponseSchema,
  vendorWorkOrderListResponseSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for vendors, engagements, and quotes (P10-T4). */
const VendorListResponse = vendorListResponseSchema.openapi('VendorListResponse');
const VendorResponse = vendorResponseSchema.openapi('VendorResponse');
const CreateVendorRequest = createVendorRequestSchema.openapi('CreateVendorRequest');
const UpdateVendorRequest = updateVendorRequestSchema.openapi('UpdateVendorRequest');
const AssignVendorRequest = assignVendorRequestSchema.openapi('AssignVendorRequest');
const UnassignVendorRequest = unassignVendorRequestSchema.openapi('UnassignVendorRequest');
const VendorAssignmentResponse = vendorAssignmentResponseSchema.openapi('VendorAssignmentResponse');
const VendorQuoteListResponse = vendorQuoteListResponseSchema.openapi('VendorQuoteListResponse');
const VendorQuoteResponse = vendorQuoteResponseSchema.openapi('VendorQuoteResponse');
const VendorQuoteListQuery = vendorQuoteListQuerySchema.openapi('VendorQuoteListQuery');
const CreateVendorQuoteRequest = createVendorQuoteRequestSchema.openapi('CreateVendorQuoteRequest');
const DecideVendorQuoteRequest = decideVendorQuoteRequestSchema.openapi('DecideVendorQuoteRequest');
const VendorWorkOrderListResponse = vendorWorkOrderListResponseSchema.openapi(
  'VendorWorkOrderListResponse',
);
const VendorWorkOrderDetailResponse = vendorWorkOrderDetailResponseSchema.openapi(
  'VendorWorkOrderDetailResponse',
);

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('VendorOrganizationParams');
const VendorParams = z
  .object({ organizationId: z.string().uuid(), vendorId: z.string().uuid() })
  .openapi('VendorPathParams');
const QuoteParams = z
  .object({ organizationId: z.string().uuid(), quoteId: z.string().uuid() })
  .openapi('VendorQuotePathParams');
const VendorOrderParams = z
  .object({ organizationId: z.string().uuid(), workOrderId: z.string().uuid() })
  .openapi('VendorWorkOrderPathParams');

const session = [{ sessionCookie: [] }];

export function registerVendorPaths(): void {
  // Declared inside the function, not at module scope: `ErrorEnvelope` comes from
  // the registry module, which imports this one — reading it during module
  // evaluation is a temporal-dead-zone error, and `openapi:write` died on it.
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks the required capability.');
  const NotFound = errorResponse('`NOT_FOUND`: no such row, or not this caller’s to see.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/vendors',
    tags: ['Vendors'],
    summary: 'List vendors',
    description:
      'The tenant’s vendor list, active first, with the two numbers the screen renders. Requires `vendor.manage`: a firm’s telephone number is a business relationship, not a resident’s information.',
    security: session,
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The vendor list.',
        content: { 'application/json': { schema: VendorListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/vendors',
    tags: ['Vendors'],
    summary: 'Add a vendor',
    description:
      'Requires `vendor.manage`. `userId` links the firm to an existing active account in this tenant so it can sign in and quote; a foreign account answers `404`, a duplicate name or linked account `409`.',
    security: session,
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateVendorRequest } } },
    },
    responses: {
      201: {
        description: 'The vendor as stored.',
        content: { 'application/json': { schema: VendorResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      409: errorResponse('`CONFLICT`: the name or linked account is taken.'),
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/vendors/{vendorId}',
    tags: ['Vendors'],
    summary: 'Edit or retire a vendor',
    description:
      'Requires `vendor.manage`. `isActive: false` retires the firm — it keeps its history and stops receiving new work. A nullable field sent as `null` clears it.',
    security: session,
    request: {
      params: VendorParams,
      body: { content: { 'application/json': { schema: UpdateVendorRequest } } },
    },
    responses: {
      200: {
        description: 'The vendor as updated.',
        content: { 'application/json': { schema: VendorResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/api/v1/organizations/{organizationId}/vendors/{vendorId}',
    tags: ['Vendors'],
    summary: 'Remove a vendor',
    description:
      'Requires `vendor.manage`. Soft delete: the row stays so its quotes and work orders remain readable, and the name becomes reusable. A firm that still holds an open work order answers `409`.',
    security: session,
    request: { params: VendorParams },
    responses: {
      204: { description: 'Removed.' },
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: the vendor still holds open work orders.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/vendor',
    tags: ['Vendors'],
    summary: 'Hand a work order to a vendor',
    description:
      'Requires `request.assign` — dispatching to a firm is the same capability as dispatching to a technician. One live firm per work order: a second assignment answers `409`, and a retired vendor `409`.',
    security: session,
    request: {
      params: VendorOrderParams,
      body: { content: { 'application/json': { schema: AssignVendorRequest } } },
    },
    responses: {
      201: {
        description: 'The engagement.',
        content: { 'application/json': { schema: VendorAssignmentResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: another vendor holds this order, or this one is retired.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/work-orders/{workOrderId}/vendor/unassign',
    tags: ['Vendors'],
    summary: 'End a vendor engagement',
    description:
      'Requires `request.assign`. Sets `unassignedAt`; the history of the engagement stays.',
    security: session,
    request: {
      params: VendorOrderParams,
      body: { content: { 'application/json': { schema: UnassignVendorRequest } } },
    },
    responses: {
      200: {
        description: 'The settled engagement.',
        content: { 'application/json': { schema: VendorAssignmentResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/vendors/quotes',
    tags: ['Vendors'],
    summary: 'List quotes',
    description:
      'Requires `vendor.manage`. Newest first; filter by `status` (the approval queue asks for `submitted`) or by `workOrderId`.',
    security: session,
    request: { params: OrganizationParams, query: VendorQuoteListQuery },
    responses: {
      200: {
        description: 'One page of quotes.',
        content: { 'application/json': { schema: VendorQuoteListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/vendors/{vendorId}/quotes',
    tags: ['Vendors'],
    summary: 'Record a quote on a vendor’s behalf',
    description:
      'Requires `vendor.manage`. `workOrderId` is required — a price without a job is a number nobody can invoice (edgeCases Q90). One live offer per firm per job: `draft` or `submitted` answers `409`.',
    security: session,
    request: {
      params: VendorParams,
      body: { content: { 'application/json': { schema: CreateVendorQuoteRequest } } },
    },
    responses: {
      201: {
        description: 'The draft.',
        content: { 'application/json': { schema: VendorQuoteResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: an open quote already exists, or the vendor is retired.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/vendors/quotes/{quoteId}/submit',
    tags: ['Vendors'],
    summary: 'Submit a quote for decision',
    description:
      '`draft → submitted`. The firm that owns the quote may submit it, and so may an administrator with `vendor.manage`. A settled or already-submitted quote answers `409 ILLEGAL_TRANSITION`.',
    security: session,
    request: { params: QuoteParams },
    responses: {
      200: {
        description: 'The submitted quote.',
        content: { 'application/json': { schema: VendorQuoteResponse } },
      },
      401: NoSession,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION`: the quote is not a draft.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/vendors/quotes/{quoteId}/decision',
    tags: ['Vendors'],
    summary: 'Approve or reject a quote',
    description:
      'Requires `quote.approve` (edgeCases Q89) — not `request.assign`: the person who can start a job is not necessarily the person who may commit money. Only a `submitted` quote can be decided, and a decision is final.',
    security: session,
    request: {
      params: QuoteParams,
      body: { content: { 'application/json': { schema: DecideVendorQuoteRequest } } },
    },
    responses: {
      200: {
        description: 'The decided quote.',
        content: { 'application/json': { schema: VendorQuoteResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`ILLEGAL_TRANSITION`: the quote is not awaiting a decision.'),
    },
  });

  // --- the firm’s own portal -------------------------------------------------

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/vendors/me/work-orders',
    tags: ['Vendors'],
    summary: 'The vendor’s own work orders',
    description:
      'No permission guard: being linked to a vendor record in this tenant is the authority, and the service resolves that link from the caller’s account. An account that is not linked to a vendor answers `403`.',
    security: session,
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'Work orders handed to the caller’s firm.',
        content: { 'application/json': { schema: VendorWorkOrderListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/vendors/me/work-orders/{workOrderId}',
    tags: ['Vendors'],
    summary: 'One job, as the vendor sees it',
    description:
      'The report’s text, the property name, the unit label, the checklist, and the firm’s own quotes. Deliberately absent: the requester’s name, phone, email, internal notes, and every other resident detail (edgeCases Q24).',
    security: session,
    request: { params: VendorOrderParams },
    responses: {
      200: {
        description: 'The job.',
        content: { 'application/json': { schema: VendorWorkOrderDetailResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/vendors/me/quotes',
    tags: ['Vendors'],
    summary: 'The vendor’s own quotes',
    description: 'Newest first. No permission guard, for the same reason as the work-order queue.',
    security: session,
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The firm’s quotes.',
        content: { 'application/json': { schema: VendorQuoteListResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/vendors/me/quotes',
    tags: ['Vendors'],
    summary: 'Quote a job the vendor holds',
    description:
      'Creates a draft. The work order must be assigned to the caller’s firm — otherwise `404`, so the endpoint is not an id oracle. One live offer per firm per job answers `409`.',
    security: session,
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateVendorQuoteRequest } } },
    },
    responses: {
      201: {
        description: 'The draft.',
        content: { 'application/json': { schema: VendorQuoteResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`CONFLICT`: an open quote already exists.'),
    },
  });
}
