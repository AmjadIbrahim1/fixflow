import {
  createInvoiceRequestSchema,
  invoiceListQuerySchema,
  invoiceListResponseSchema,
  invoicePaymentResponseSchema,
  invoiceResponseSchema,
  issueInvoiceRequestSchema,
  recordPaymentRequestSchema,
  updateInvoiceRequestSchema,
  voidInvoiceRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for invoices and payments (P11-T2). */
const InvoiceListResponse = invoiceListResponseSchema.openapi('InvoiceListResponse');
const InvoiceResponse = invoiceResponseSchema.openapi('InvoiceResponse');
const InvoicePaymentResponse = invoicePaymentResponseSchema.openapi('InvoicePaymentResponse');
const CreateInvoiceRequest = createInvoiceRequestSchema.openapi('CreateInvoiceRequest');
const UpdateInvoiceRequest = updateInvoiceRequestSchema.openapi('UpdateInvoiceRequest');
const IssueInvoiceRequest = issueInvoiceRequestSchema.openapi('IssueInvoiceRequest');
const RecordPaymentRequest = recordPaymentRequestSchema.openapi('RecordPaymentRequest');
const VoidInvoiceRequest = voidInvoiceRequestSchema.openapi('VoidInvoiceRequest');
const InvoiceListQuery = invoiceListQuerySchema.openapi('InvoiceListQuery');

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('BillingOrganizationParams');
const InvoiceParams = z
  .object({ organizationId: z.string().uuid(), invoiceId: z.string().uuid() })
  .openapi('InvoicePathParams');

export function registerBillingPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const GuardError = errorResponse('`FORBIDDEN`: the caller lacks `invoice.manage`.');
  const NotFound = errorResponse('`NOT_FOUND`: no such invoice in this tenant.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');
  const Conflict = errorResponse(
    '`CONFLICT`: the work order is not completed, already has a live invoice, or the state does not allow this action.',
  );
  const Stale = errorResponse('`STALE_VERSION`: the draft changed since it was read.');
  const Overpayment = errorResponse(
    '`PAYMENT_EXCEEDS_BALANCE`: the receipt is larger than what remains.',
  );

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/invoices',
    tags: ['Billing'],
    summary: 'List invoices',
    description:
      'Requires `invoice.manage`. Newest first, filterable by status, work order, or a text search across the invoice number, the work-order title, and the request code/title. Each row carries the paid amount and the remaining balance as decimal strings.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams, query: InvoiceListQuery },
    responses: {
      200: {
        description: 'The invoice page.',
        content: { 'application/json': { schema: InvoiceListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/invoices',
    tags: ['Billing'],
    summary: 'Create a draft invoice from a completed work order',
    description:
      'Requires `invoice.manage`. The work order must be `completed` and must not already have a live invoice. `work_order_id` is required (edge Q90); one live bill per job is enforced by a partial unique index. When `lines` is omitted the server prefills: the approved vendor quote first, then the logged minutes, then the work-order title (the last two at `0.00`, for the draft to price). Totals are computed in integer piasters; tax is basis points (1400 = 14.00%), rounded once after the line sum. A number (`INV-000001`) is allocated per tenant immediately and never reused.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: { content: { 'application/json': { schema: CreateInvoiceRequest } } },
    },
    responses: {
      201: {
        description: 'The draft as stored.',
        content: { 'application/json': { schema: InvoiceResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: Conflict,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/invoices/{invoiceId}',
    tags: ['Billing'],
    summary: 'One invoice with its lines and receipts',
    description:
      'Requires `invoice.manage`. Returns the lines, the payments (with the member who recorded each one, the method, and the received time), and the paid/balance amounts.',
    security: [{ sessionCookie: [] }],
    request: { params: InvoiceParams },
    responses: {
      200: {
        description: 'The invoice detail.',
        content: { 'application/json': { schema: InvoiceResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/invoices/{invoiceId}',
    tags: ['Billing'],
    summary: 'Edit a draft invoice',
    description:
      'Requires `invoice.manage`. Only a `draft` can be edited; an issued invoice answers `409 INVOICE_ALREADY_ISSUED` and must be voided and replaced. `version` is required (optimistic locking; a stale value answers `409 STALE_VERSION`). Lines are replaced as a set so the totals are recomputed from the same rows that are stored.',
    security: [{ sessionCookie: [] }],
    request: {
      params: InvoiceParams,
      body: { content: { 'application/json': { schema: UpdateInvoiceRequest } } },
    },
    responses: {
      200: {
        description: 'The updated draft.',
        content: { 'application/json': { schema: InvoiceResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: Stale,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/invoices/{invoiceId}/issue',
    tags: ['Billing'],
    summary: 'Issue a draft and store its PDF snapshot',
    description:
      'Requires `invoice.manage`. Requires at least one line and a positive total. The invoice is rendered once, hashed (SHA-256), and stored; the invoice row pins the key, hash, size, and creation time. Issuing twice answers `409 INVOICE_ALREADY_ISSUED`. The financial fields and lines are frozen from this point.',
    security: [{ sessionCookie: [] }],
    request: {
      params: InvoiceParams,
      body: { content: { 'application/json': { schema: IssueInvoiceRequest } } },
    },
    responses: {
      200: {
        description: 'The issued invoice.',
        content: { 'application/json': { schema: InvoiceResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: Conflict,
      503: errorResponse('`PDF_UNAVAILABLE`: the renderer is not usable right now.'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/invoices/{invoiceId}/payments',
    tags: ['Billing'],
    summary: 'Record a payment',
    description:
      'Requires `invoice.manage`. The invoice must be `issued` or `partially_paid`. The sum of receipts may not exceed the total (`400 PAYMENT_EXCEEDS_BALANCE`; a database trigger repeats the rule under a row lock). The recorder is the session member, never a body field; `receivedAt` is when the money arrived. The status is derived: `partially_paid` while a balance remains, `paid` when it is covered.',
    security: [{ sessionCookie: [] }],
    request: {
      params: InvoiceParams,
      body: { content: { 'application/json': { schema: RecordPaymentRequest } } },
    },
    responses: {
      201: {
        description: 'The receipt and the updated invoice.',
        content: { 'application/json': { schema: InvoicePaymentResponse } },
      },
      400: Overpayment,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: Conflict,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/invoices/{invoiceId}/void',
    tags: ['Billing'],
    summary: 'Void an unsettled invoice',
    description:
      'Requires `invoice.manage`. A reason is required and recorded. A `paid` invoice cannot be voided (`409 ILLEGAL_TRANSITION`); reversing settled money is a credit note, not an edit. The number, lines, payments, and issue snapshot stay on record.',
    security: [{ sessionCookie: [] }],
    request: {
      params: InvoiceParams,
      body: { content: { 'application/json': { schema: VoidInvoiceRequest } } },
    },
    responses: {
      200: {
        description: 'The voided invoice.',
        content: { 'application/json': { schema: InvoiceResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: Conflict,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/invoices/{invoiceId}/pdf',
    tags: ['Billing'],
    summary: 'Download the invoice PDF',
    description:
      'Requires `invoice.manage`. For an issued invoice this serves the **stored issue snapshot** and verifies its SHA-256 and size; it never re-renders. A draft gets a preview rendered from the current draft. A missing or altered snapshot answers `409 INVOICE_PDF_MISSING` rather than producing a new document that claims to be the old one.',
    security: [{ sessionCookie: [] }],
    request: { params: InvoiceParams },
    responses: {
      200: {
        description: 'The PDF document.',
        content: { 'application/pdf': { schema: z.string().openapi({ format: 'binary' }) } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
      409: errorResponse('`INVOICE_PDF_MISSING`: the stored snapshot is unavailable.'),
      503: errorResponse('`PDF_UNAVAILABLE`: the renderer is not usable right now.'),
    },
  });
}
