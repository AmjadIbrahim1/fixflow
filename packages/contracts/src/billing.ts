import { INVOICE_STATUSES, LOCALES, PAYMENT_METHODS } from '@fixflow/shared';
import { z } from 'zod';

import { moneyAmountSchema, positiveMoneyAmountSchema } from './vendors.js';

/**
 * Invoices, their lines, and their payments over HTTP (P11-T2).
 *
 * Money is a **decimal string** here for the same reason it is on a vendor quote:
 * `0.1 + 0.2` is not a currency. The service converts it to integer piasters before
 * doing any arithmetic, and the response carries the decimal strings the database
 * stores without ever round-tripping them through a JavaScript float.
 *
 * A summary carries the work order and request names it was billed against. The
 * screen that lists bills is a list of *jobs that were paid for*, not a list of
 * UUIDs, and a second request per row to resolve those names is a second place for
 * the list to disagree with itself.
 */
export const invoiceStatusSchema = z.enum(INVOICE_STATUSES);
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);

export const invoiceLineSchema = z.object({
  id: z.string().uuid(),
  description: z.string(),
  amount: moneyAmountSchema,
  position: z.number().int().nonnegative(),
});

export const paymentSchema = z.object({
  id: z.string().uuid(),
  amount: moneyAmountSchema,
  method: paymentMethodSchema,
  reference: z.string().nullable(),
  /** When the money was received; `createdAt` is when it was recorded. */
  receivedAt: z.string().datetime(),
  /** Who recorded it. Part of the audit, never invented by the client. */
  recordedByMemberId: z.string().uuid(),
  recordedByName: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export const invoiceSchema = z.object({
  id: z.string().uuid(),
  invoiceNumber: z.string(),
  workOrderId: z.string().uuid(),
  workOrderTitle: z.string(),
  requestId: z.string().uuid(),
  requestCode: z.string(),
  requestTitle: z.string(),
  propertyName: z.string(),
  unitLabel: z.string().nullable(),
  /** EGP-only in this phase (D4); the column exists for the second currency. */
  currency: z.literal('EGP'),
  status: invoiceStatusSchema,
  subtotal: moneyAmountSchema,
  tax: moneyAmountSchema,
  total: moneyAmountSchema,
  taxRateBasisPoints: z.number().int().min(0).max(10_000),
  /** Sum of the receipts, and what remains. Both are decimal strings. */
  paidAmount: moneyAmountSchema,
  balance: moneyAmountSchema,
  lineCount: z.number().int().nonnegative(),
  issuedAt: z.string().datetime().nullable(),
  dueAt: z.string().datetime().nullable(),
  voidedAt: z.string().datetime().nullable(),
  voidReason: z.string().nullable(),
  version: z.number().int().min(1),
  createdByMemberId: z.string().uuid(),
  createdByName: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const invoiceDetailSchema = invoiceSchema.extend({
  lines: z.array(invoiceLineSchema),
  payments: z.array(paymentSchema),
});

export const invoiceListResponseSchema = z.object({
  data: z.array(invoiceSchema),
  nextCursor: z.string().nullable(),
});

export const invoiceResponseSchema = z.object({ invoice: invoiceDetailSchema });

export const invoicePaymentResponseSchema = z.object({
  invoice: invoiceDetailSchema,
  payment: paymentSchema,
});

export const invoiceListQuerySchema = z
  .object({
    status: invoiceStatusSchema.optional(),
    workOrderId: z.string().uuid().optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

export const invoiceLineInputSchema = z
  .object({
    description: z.string().trim().min(1).max(300),
    amount: moneyAmountSchema,
  })
  .strict();

export const createInvoiceRequestSchema = z
  .object({
    /** Q90: the bill always names the completed job it pays for. */
    workOrderId: z.string().uuid(),
    dueAt: z.string().datetime().optional(),
    taxRateBasisPoints: z.number().int().min(0).max(10_000).default(0),
    /**
     * Omitted means "prefill from the job": an approved vendor quote first, then
     * the work logs, then the work-order title. A provided list replaces that.
     */
    lines: z.array(invoiceLineInputSchema).min(1).max(100).optional(),
  })
  .strict();

export const updateInvoiceRequestSchema = z
  .object({
    version: z.number().int().min(1),
    taxRateBasisPoints: z.number().int().min(0).max(10_000).optional(),
    dueAt: z.string().datetime().nullable().optional(),
    lines: z.array(invoiceLineInputSchema).min(1).max(100).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.taxRateBasisPoints !== undefined ||
      value.dueAt !== undefined ||
      value.lines !== undefined,
    { message: 'at least one of taxRateBasisPoints, dueAt or lines must be provided' },
  );

export const issueInvoiceRequestSchema = z
  .object({
    /** Optimistic locking: two people must not issue the same draft together. */
    version: z.number().int().min(1),
    dueAt: z.string().datetime().optional(),
    /** The language of the stored issue PDF. */
    lang: z.enum(LOCALES).optional(),
  })
  .strict();

export const recordPaymentRequestSchema = z
  .object({
    /** Q103: zero is not a payment; the guard below would throw a `RangeError`. */
    amount: positiveMoneyAmountSchema,
    method: paymentMethodSchema,
    reference: z.string().trim().min(1).max(100).optional(),
    receivedAt: z.string().datetime().optional(),
  })
  .strict();

export const voidInvoiceRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    version: z.number().int().min(1),
  })
  .strict();

export type InvoiceLine = z.infer<typeof invoiceLineSchema>;
export type Payment = z.infer<typeof paymentSchema>;
export type Invoice = z.infer<typeof invoiceSchema>;
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;
export type InvoiceListResponse = z.infer<typeof invoiceListResponseSchema>;
export type InvoiceResponse = z.infer<typeof invoiceResponseSchema>;
export type InvoicePaymentResponse = z.infer<typeof invoicePaymentResponseSchema>;
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
export type CreateInvoiceRequest = z.infer<typeof createInvoiceRequestSchema>;
export type UpdateInvoiceRequest = z.infer<typeof updateInvoiceRequestSchema>;
export type IssueInvoiceRequest = z.infer<typeof issueInvoiceRequestSchema>;
export type RecordPaymentRequest = z.infer<typeof recordPaymentRequestSchema>;
export type VoidInvoiceRequest = z.infer<typeof voidInvoiceRequestSchema>;
