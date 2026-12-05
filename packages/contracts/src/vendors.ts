import {
  QUOTE_STATUSES,
  REQUEST_PRIORITIES,
  REQUEST_STATUSES,
  WORK_ORDER_STATUSES,
} from '@fixflow/shared';
import { z } from 'zod';

/**
 * Vendors, their assignments, and their quotes over HTTP (P10-T4).
 *
 * Two audiences share this file, and the split is the design:
 *
 *  - **The operations team** (`vendor.manage`, `request.assign`, `quote.approve`)
 *    keeps the vendor list, hands a work order to a firm, and decides the price.
 *  - **The firm itself** reads only its own jobs through `/vendors/me/*`. Those
 *    projections deliberately carry **no requester identity** — no name, no
 *    phone, no email — because a vendor enters a flat to fix a valve, not to
 *    acquire a list of residents (edgeCases Q24 and its follow-up).
 *
 * Money is a **decimal string**, never a number: `0.1 + 0.2` is not a currency,
 * and this column is read back into an invoice in P11. Two decimal places, no
 * currency symbol, no thousands separators — formatting belongs to the screen.
 */
export const moneyAmountSchema = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'amount must be a decimal string with at most two places');

/**
 * A money amount that must actually move money (edgeCases Q103).
 *
 * `moneyAmountSchema` describes the *format*; a line can legitimately be zero
 * because a free item is still a line on the bill. A payment cannot: zero is not
 * a receipt, and the shared balance guard throws a `RangeError` for it. Refusing
 * it here means the caller gets the ordinary `400 VALIDATION_ERROR` with a field
 * path instead of a 500 from a domain invariant that never expected a malformed
 * input to reach it.
 */
export const positiveMoneyAmountSchema = moneyAmountSchema.refine(
  (value) => !/^0+(?:\.0{1,2})?$/.test(value),
  { message: 'amount must be greater than zero' },
);

export const quoteStatusSchema = z.enum(QUOTE_STATUSES);

/** A firm the tenant hires, with the numbers the list screen shows. */
export const vendorSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  contactName: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  notes: z.string().nullable(),
  /** Retired vendors keep their history and refuse new work. */
  isActive: z.boolean(),
  /** The portal account, when the firm signs in for itself. */
  userId: z.string().uuid().nullable(),
  linkedMemberName: z.string().nullable(),
  openWorkOrders: z.number().int(),
  quotesAwaitingDecision: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const vendorListResponseSchema = z.object({ data: z.array(vendorSchema) });

export const vendorResponseSchema = z.object({ vendor: vendorSchema });

export const createVendorRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    contactName: z.string().trim().min(1).max(120).optional(),
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    phone: z.string().trim().min(3).max(40).optional(),
    notes: z.string().trim().max(1_000).optional(),
    /** Links the firm to an existing account in this tenant. */
    userId: z.string().uuid().optional(),
  })
  .strict();

export const updateVendorRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    contactName: z.string().trim().min(1).max(120).nullable().optional(),
    email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
    phone: z.string().trim().min(3).max(40).nullable().optional(),
    notes: z.string().trim().max(1_000).nullable().optional(),
    userId: z.string().uuid().nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'at least one field must be provided',
  });

export const assignVendorRequestSchema = z.object({ vendorId: z.string().uuid() }).strict();

export const unassignVendorRequestSchema = z.object({ vendorId: z.string().uuid() }).strict();

export const vendorAssignmentSchema = z.object({
  workOrderId: z.string().uuid(),
  vendorId: z.string().uuid(),
  vendorName: z.string(),
  assignedAt: z.string().datetime(),
  unassignedAt: z.string().datetime().nullable(),
});

/** A price, as the operations team and the firm both see it. */
export const vendorQuoteSchema = z.object({
  id: z.string().uuid(),
  workOrderId: z.string().uuid(),
  workOrderTitle: z.string(),
  requestCode: z.string(),
  vendorId: z.string().uuid(),
  vendorName: z.string(),
  amount: moneyAmountSchema,
  currency: z.literal('EGP'),
  status: quoteStatusSchema,
  note: z.string().nullable(),
  submittedAt: z.string().datetime().nullable(),
  decidedAt: z.string().datetime().nullable(),
  decidedByName: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const vendorQuoteListResponseSchema = z.object({ data: z.array(vendorQuoteSchema) });

export const vendorQuoteResponseSchema = z.object({ quote: vendorQuoteSchema });

/**
 * A quote always names its work order (edgeCases Q90's rule, applied to the
 * money document that exists in this phase). Creating one from a phone call and
 * creating one from the portal take the same body shape, so "which job is this
 * for?" cannot be forgotten in either path.
 */
export const createVendorQuoteRequestSchema = z
  .object({
    workOrderId: z.string().uuid(),
    amount: moneyAmountSchema,
    note: z.string().trim().max(1_000).optional(),
  })
  .strict();

export const decideVendorQuoteRequestSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(1_000).optional(),
  })
  .strict();

export const vendorQuoteListQuerySchema = z
  .object({
    status: quoteStatusSchema.optional(),
    workOrderId: z.string().uuid().optional(),
  })
  .strict();

/**
 * A job as the firm sees it: what to do, where, and under what priority — never
 * who reported it.
 */
export const vendorWorkOrderSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  status: z.enum(WORK_ORDER_STATUSES),
  scheduledAt: z.string().datetime().nullable(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  requestCode: z.string(),
  requestTitle: z.string(),
  requestPriority: z.enum(REQUEST_PRIORITIES),
  /** The firm's own open offer on this job, if it has one. */
  openQuoteStatus: quoteStatusSchema.nullable(),
});

export const vendorWorkOrderListResponseSchema = z.object({
  data: z.array(vendorWorkOrderSummarySchema),
});

export const vendorWorkOrderDetailSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  status: z.enum(WORK_ORDER_STATUSES),
  scheduledAt: z.string().datetime().nullable(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  /**
   * The part of the report a contractor needs. `description` is the resident's
   * own words and is shown as written; identity is not.
   */
  request: z.object({
    code: z.string(),
    title: z.string(),
    description: z.string(),
    priority: z.enum(REQUEST_PRIORITIES),
    status: z.enum(REQUEST_STATUSES),
    propertyName: z.string(),
    unitLabel: z.string().nullable(),
  }),
  tasks: z.array(
    z.object({
      id: z.string().uuid(),
      position: z.number().int(),
      label: z.string(),
      done: z.boolean(),
    }),
  ),
  quotes: z.array(vendorQuoteSchema),
});

export const vendorWorkOrderDetailResponseSchema = z.object({
  workOrder: vendorWorkOrderDetailSchema,
});

export const vendorAssignmentResponseSchema = z.object({ assignment: vendorAssignmentSchema });

export type Vendor = z.infer<typeof vendorSchema>;
export type VendorListResponse = z.infer<typeof vendorListResponseSchema>;
export type VendorResponse = z.infer<typeof vendorResponseSchema>;
export type CreateVendorRequest = z.infer<typeof createVendorRequestSchema>;
export type UpdateVendorRequest = z.infer<typeof updateVendorRequestSchema>;
export type AssignVendorRequest = z.infer<typeof assignVendorRequestSchema>;
export type UnassignVendorRequest = z.infer<typeof unassignVendorRequestSchema>;
export type VendorAssignment = z.infer<typeof vendorAssignmentSchema>;
export type VendorAssignmentResponse = z.infer<typeof vendorAssignmentResponseSchema>;
export type VendorQuote = z.infer<typeof vendorQuoteSchema>;
export type VendorQuoteListResponse = z.infer<typeof vendorQuoteListResponseSchema>;
export type VendorQuoteResponse = z.infer<typeof vendorQuoteResponseSchema>;
export type VendorQuoteListQuery = z.infer<typeof vendorQuoteListQuerySchema>;
export type CreateVendorQuoteRequest = z.infer<typeof createVendorQuoteRequestSchema>;
export type DecideVendorQuoteRequest = z.infer<typeof decideVendorQuoteRequestSchema>;
export type VendorWorkOrderSummary = z.infer<typeof vendorWorkOrderSummarySchema>;
export type VendorWorkOrderListResponse = z.infer<typeof vendorWorkOrderListResponseSchema>;
export type VendorWorkOrderDetail = z.infer<typeof vendorWorkOrderDetailSchema>;
export type VendorWorkOrderDetailResponse = z.infer<typeof vendorWorkOrderDetailResponseSchema>;
