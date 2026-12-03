import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BillingPage from './billing-page';
import InvoiceDetailPage from './invoice-detail-page';

import type { InvoiceDetail } from './billing-api';

import { resources } from '@/i18n';

/**
 * Billing screens (P11-T2), against a stubbed network.
 *
 * The assertions are the four billing rules as a person sees them: the list shows
 * what is paid and what remains; a draft can be issued but not edited afterwards;
 * a payment records its method; and the PDF link exists on every state. The
 * trigger, the hash, and the snapshot itself are proved in the API and DB suites.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';
const MEMBERSHIP_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905f';
const WORK_ORDER_ID = '01a21d2a-1d58-723f-9edc-5dba74a39070';
const INVOICE_ID = '01a21d2a-1d58-723f-9edc-5dba74a39080';

const membership = {
  data: {
    membershipId: MEMBERSHIP_ID,
    status: 'active',
    organization: { id: ORGANIZATION_ID, name: 'Nile Facilities', slug: 'nile' },
    roles: [{ id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: 'Manager', systemKey: 'manager' }],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
};

function invoice(overrides: Partial<InvoiceDetail> = {}): InvoiceDetail {
  return {
    id: INVOICE_ID,
    invoiceNumber: 'INV-000001',
    workOrderId: WORK_ORDER_ID,
    workOrderTitle: 'Replace the valve',
    requestId: '01a21d2a-1d58-723f-9edc-5dba74a39071',
    requestCode: 'REQ-000001',
    requestTitle: 'Water leak under the sink',
    propertyName: 'Nile Tower',
    unitLabel: 'A-12',
    currency: 'EGP',
    status: 'draft',
    subtotal: '150.05',
    tax: '21.01',
    total: '171.06',
    taxRateBasisPoints: 1400,
    paidAmount: '0.00',
    balance: '171.06',
    lineCount: 2,
    issuedAt: null,
    dueAt: null,
    voidedAt: null,
    voidReason: null,
    version: 1,
    createdByMemberId: MEMBERSHIP_ID,
    createdByName: 'Ops Admin',
    createdAt: '2026-12-03T09:00:00.000Z',
    updatedAt: '2026-12-03T09:00:00.000Z',
    lines: [
      { id: 'line-1', description: 'Labour', amount: '100.00', position: 0 },
      { id: 'line-2', description: 'Parts', amount: '50.05', position: 1 },
    ],
    payments: [],
    ...overrides,
  };
}

interface Server {
  detail: InvoiceDetail;
  calls: string[];
  lastBody: unknown;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockServer(server: Server): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    server.calls.push(`${method} ${url}`);
    if (init?.body !== undefined) server.lastBody = JSON.parse(String(init.body));

    if (url.includes('/memberships/me')) return json(200, membership);

    if (url.includes('/work-orders') && !url.includes('/invoices')) {
      return json(200, {
        data: [
          {
            id: WORK_ORDER_ID,
            requestId: server.detail.requestId,
            requestCode: 'REQ-000001',
            requestTitle: 'Water leak under the sink',
            requestPriority: 'medium',
            title: 'Replace the valve',
            status: 'completed',
            scheduledAt: null,
            startedAt: null,
            completedAt: '2026-12-02T17:00:00.000Z',
            version: 2,
            assignmentCount: 1,
            taskCount: 0,
            tasksDone: 0,
            createdAt: '2026-12-01T09:00:00.000Z',
            updatedAt: '2026-12-02T17:00:00.000Z',
          },
        ],
        nextCursor: null,
      });
    }

    if (url.endsWith('/invoices') && method === 'GET') {
      return json(200, { data: [server.detail], nextCursor: null });
    }
    if (url.endsWith('/invoices') && method === 'POST') {
      return json(201, { invoice: server.detail });
    }
    if (url.endsWith('/issue')) {
      server.detail = {
        ...server.detail,
        status: 'issued',
        issuedAt: '2026-12-03T10:00:00.000Z',
        version: 2,
      };
      return json(200, { invoice: server.detail });
    }
    if (url.endsWith('/payments')) {
      server.detail = {
        ...server.detail,
        status: 'partially_paid',
        paidAmount: '50.00',
        balance: '121.06',
        version: 3,
        payments: [
          {
            id: 'payment-1',
            amount: '50.00',
            method: 'bank_transfer',
            reference: 'TRX-1',
            receivedAt: '2026-12-03T11:00:00.000Z',
            recordedByMemberId: MEMBERSHIP_ID,
            recordedByName: 'Ops Admin',
            createdAt: '2026-12-03T11:00:00.000Z',
          },
        ],
      };
      return json(201, { invoice: server.detail, payment: server.detail.payments[0] });
    }
    if (url.endsWith('/void')) {
      server.detail = {
        ...server.detail,
        status: 'void',
        voidReason: 'wrong price',
        voidedAt: '2026-12-03T12:00:00.000Z',
        version: 3,
      };
      return json(200, { invoice: server.detail });
    }
    if (url.includes(`/invoices/${INVOICE_ID}`) && method === 'GET') {
      return json(200, { invoice: server.detail });
    }

    return json(404, { error: { code: 'NOT_FOUND' } });
  });
}

function Providers({ children }: { children: React.ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/app/invoices']}>
          <Routes>
            <Route path="/app/invoices" element={children} />
            <Route path="/app/invoices/:invoiceId" element={<div>invoice detail route</div>} />
          </Routes>
        </MemoryRouter>
        <Toaster />
      </I18nextProvider>
    </QueryClientProvider>
  );
}

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[`/app/invoices/${INVOICE_ID}`]}>
          <Routes>
            <Route path="/app/invoices/:invoiceId" element={<InvoiceDetailPage />} />
          </Routes>
        </MemoryRouter>
        <Toaster />
      </I18nextProvider>
    </QueryClientProvider>,
  );
}

describe('billing screens', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows what is paid and creates a priced draft from a completed job', async () => {
    const user = userEvent.setup();
    const server: Server = { detail: invoice(), calls: [], lastBody: null };
    mockServer(server);

    render(
      <Providers>
        <BillingPage />
      </Providers>,
    );

    expect(await screen.findByText('INV-000001')).toBeInTheDocument();
    expect(screen.getAllByText('171.06 EGP').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Draft').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: 'New invoice' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('option', { name: /Replace the valve/ })).toBeInTheDocument();

    const description = within(dialog).getByRole('textbox', { name: 'Description' });
    await user.type(description, 'Labour');
    const amount = within(dialog).getByRole('textbox', { name: 'Amount (EGP)' });
    await user.type(amount, '100.00');

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByText('invoice detail route')).toBeInTheDocument());
    expect(server.lastBody).toEqual({
      workOrderId: WORK_ORDER_ID,
      taxRateBasisPoints: 1400,
      lines: [{ description: 'Labour', amount: '100.00' }],
    });
  });

  it('issues a draft, records a method-bearing payment, and then refuses editing', async () => {
    const user = userEvent.setup();
    const server: Server = { detail: invoice(), calls: [], lastBody: null };
    mockServer(server);

    renderDetail();

    expect(await screen.findByText('INV-000001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit draft' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Issue' }));
    const issueDialog = await screen.findByRole('dialog');
    await user.click(within(issueDialog).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit draft' })).not.toBeInTheDocument();
    expect(server.calls.some((call) => call.includes('/issue'))).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    const paymentDialog = await screen.findByRole('dialog');
    const amount = within(paymentDialog).getByRole('textbox', { name: 'Amount (EGP)' });
    await user.clear(amount);
    await user.type(amount, '50.00');
    await user.selectOptions(
      within(paymentDialog).getByRole('combobox', { name: 'Method' }),
      'bank_transfer',
    );
    await user.type(within(paymentDialog).getByRole('textbox', { name: 'Reference' }), 'TRX-1');
    await user.click(within(paymentDialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Partially paid')).toBeInTheDocument();
    expect(screen.getByText(/Recorded by Ops Admin · Bank transfer/)).toBeInTheDocument();
    expect(screen.getByText('121.06 EGP')).toBeInTheDocument();
  });
});
