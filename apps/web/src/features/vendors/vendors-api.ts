import { api } from '@/lib/http';

/**
 * Vendors and their quotes (P10-T4).
 *
 * Shapes mirror `packages/contracts` by hand, like every other API module here:
 * importing the package would ship the Zod validators to the browser to describe
 * data the server already validated.
 *
 * `amount` is a **string** on purpose. It is `numeric(12,2)` in Postgres and the
 * server hands it back exactly as stored; turning it into a JS number here would
 * reintroduce the float rounding the column type exists to avoid.
 */

export type QuoteStatus = 'draft' | 'submitted' | 'approved' | 'rejected';

export interface VendorRow {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  isActive: boolean;
  userId: string | null;
  linkedMemberName: string | null;
  openWorkOrders: number;
  quotesAwaitingDecision: number;
  createdAt: string;
  updatedAt: string;
}

export interface QuoteRow {
  id: string;
  workOrderId: string;
  workOrderTitle: string;
  requestCode: string;
  vendorId: string;
  vendorName: string;
  amount: string;
  currency: 'EGP';
  status: QuoteStatus;
  note: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateVendorInput {
  name: string;
  contactName?: string;
  email?: string;
  phone?: string;
  notes?: string;
}

export interface UpdateVendorInput {
  name?: string;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

export const vendorsApi = {
  list: (organizationId: string) =>
    api.get<{ data: VendorRow[] }>(`/organizations/${organizationId}/vendors`),

  create: (organizationId: string, input: CreateVendorInput) =>
    api.post<{ vendor: VendorRow }>(`/organizations/${organizationId}/vendors`, { body: input }),

  update: (organizationId: string, vendorId: string, input: UpdateVendorInput) =>
    api.patch<{ vendor: VendorRow }>(`/organizations/${organizationId}/vendors/${vendorId}`, {
      body: input,
    }),

  remove: (organizationId: string, vendorId: string) =>
    api.delete<void>(`/organizations/${organizationId}/vendors/${vendorId}`),

  quotes: (organizationId: string, status?: QuoteStatus) =>
    api.get<{ data: QuoteRow[] }>(`/organizations/${organizationId}/vendors/quotes`, {
      query: status === undefined ? {} : { status },
    }),

  decide: (
    organizationId: string,
    quoteId: string,
    input: { decision: 'approve' | 'reject'; note?: string },
  ) =>
    api.post<{ quote: QuoteRow }>(
      `/organizations/${organizationId}/vendors/quotes/${quoteId}/decision`,
      { body: input },
    ),
};
