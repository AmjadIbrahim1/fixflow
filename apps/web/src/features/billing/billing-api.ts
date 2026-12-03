import type { QueryValue } from '@/lib/api';

import { api } from '@/lib/http';

/**
 * Invoices and payments (P11-T2).
 *
 * The shapes mirror `packages/contracts` by hand, like every other browser API
 * module: importing the package would ship the Zod validators to the client for
 * data the server already validated.
 *
 * Money stays a decimal string all the way to the screen. A formatter may add
 * `EGP`, but nothing here parses it into a float.
 */
export type InvoiceStatus = 'draft' | 'issued' | 'partially_paid' | 'paid' | 'void';
export type PaymentMethod = 'cash' | 'bank_transfer' | 'cheque';

export interface InvoiceLineRow {
  id: string;
  description: string;
  amount: string;
  position: number;
}

export interface PaymentRow {
  id: string;
  amount: string;
  method: PaymentMethod;
  reference: string | null;
  receivedAt: string;
  recordedByMemberId: string;
  recordedByName: string | null;
  createdAt: string;
}

export interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  workOrderId: string;
  workOrderTitle: string;
  requestId: string;
  requestCode: string;
  requestTitle: string;
  propertyName: string;
  unitLabel: string | null;
  currency: 'EGP';
  status: InvoiceStatus;
  subtotal: string;
  tax: string;
  total: string;
  taxRateBasisPoints: number;
  paidAmount: string;
  balance: string;
  lineCount: number;
  issuedAt: string | null;
  dueAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  version: number;
  createdByMemberId: string;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceDetail extends InvoiceRow {
  lines: InvoiceLineRow[];
  payments: PaymentRow[];
}

export interface InvoiceListResponse {
  data: InvoiceRow[];
  nextCursor: string | null;
}

export interface InvoiceListQuery {
  status?: InvoiceStatus;
  workOrderId?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface InvoiceLineInput {
  description: string;
  amount: string;
}

export interface CreateInvoiceInput {
  workOrderId: string;
  dueAt?: string;
  taxRateBasisPoints: number;
  lines?: InvoiceLineInput[];
}

export interface UpdateInvoiceInput {
  version: number;
  taxRateBasisPoints?: number;
  dueAt?: string | null;
  lines?: InvoiceLineInput[];
}

export interface RecordPaymentInput {
  amount: string;
  method: PaymentMethod;
  reference?: string;
  receivedAt?: string;
}

function asQuery(query: InvoiceListQuery): Record<string, QueryValue> {
  return {
    status: query.status,
    workOrderId: query.workOrderId,
    q: query.q,
    cursor: query.cursor,
    limit: query.limit,
  };
}

export const billingApi = {
  list: (organizationId: string, query: InvoiceListQuery = {}) =>
    api.get<InvoiceListResponse>(`/organizations/${organizationId}/invoices`, {
      query: asQuery(query),
    }),

  detail: (organizationId: string, invoiceId: string) =>
    api.get<{ invoice: InvoiceDetail }>(`/organizations/${organizationId}/invoices/${invoiceId}`),

  create: (organizationId: string, input: CreateInvoiceInput) =>
    api.post<{ invoice: InvoiceDetail }>(`/organizations/${organizationId}/invoices`, {
      body: input,
    }),

  update: (organizationId: string, invoiceId: string, input: UpdateInvoiceInput) =>
    api.patch<{ invoice: InvoiceDetail }>(
      `/organizations/${organizationId}/invoices/${invoiceId}`,
      { body: input },
    ),

  issue: (
    organizationId: string,
    invoiceId: string,
    input: { version: number; dueAt?: string; lang?: 'ar' | 'en' },
  ) =>
    api.post<{ invoice: InvoiceDetail }>(
      `/organizations/${organizationId}/invoices/${invoiceId}/issue`,
      { body: input },
    ),

  recordPayment: (organizationId: string, invoiceId: string, input: RecordPaymentInput) =>
    api.post<{ invoice: InvoiceDetail; payment: PaymentRow }>(
      `/organizations/${organizationId}/invoices/${invoiceId}/payments`,
      { body: input },
    ),

  void: (organizationId: string, invoiceId: string, input: { version: number; reason: string }) =>
    api.post<{ invoice: InvoiceDetail }>(
      `/organizations/${organizationId}/invoices/${invoiceId}/void`,
      { body: input },
    ),

  /** A same-origin URL the browser can open; the session cookie travels with it. */
  pdfUrl: (organizationId: string, invoiceId: string) =>
    `/api/v1/organizations/${organizationId}/invoices/${invoiceId}/pdf`,
};
