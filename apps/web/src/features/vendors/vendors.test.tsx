import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import VendorsPage from './vendors-page';

import type { QuoteRow, VendorRow } from './vendors-api';

import { resources } from '@/i18n';

/**
 * The vendor screen (P10-T4), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module, and the stub keeps the rows, so
 * an invalidation that never happens shows up as a list that did not change. The
 * assertions are about what an operations manager can *do* here: add a firm,
 * retire one without losing its history, and decide the price that is waiting.
 *
 * The approval test is the important one — a screen that renders a button which
 * does nothing is exactly the defect this file exists to catch.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';

const membership = {
  data: {
    membershipId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
    status: 'active',
    organization: { id: ORGANIZATION_ID, name: 'Nile Facilities', slug: 'nile' },
    roles: [
      { id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: 'Org Admin', systemKey: 'org_admin' },
    ],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
};

function vendor(overrides: Partial<VendorRow> = {}): VendorRow {
  return {
    id: '01a21d2a-1d58-723f-9edc-5dba74a39080',
    name: 'ACME Maintenance',
    contactName: 'Hassan',
    email: 'quotes@acme.example.test',
    phone: '+20 100 000 0000',
    notes: null,
    isActive: true,
    userId: null,
    linkedMemberName: null,
    openWorkOrders: 2,
    quotesAwaitingDecision: 0,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    ...overrides,
  };
}

function quote(overrides: Partial<QuoteRow> = {}): QuoteRow {
  return {
    id: '01a21d2a-1d58-723f-9edc-5dba74a39081',
    workOrderId: '01a21d2a-1d58-723f-9edc-5dba74a39082',
    workOrderTitle: 'Replace the valve',
    requestCode: 'REQ-000003',
    vendorId: '01a21d2a-1d58-723f-9edc-5dba74a39080',
    vendorName: 'ACME Maintenance',
    amount: '1500.00',
    currency: 'EGP',
    status: 'submitted',
    note: 'Includes the valve',
    submittedAt: '2026-12-02T10:00:00.000Z',
    decidedAt: null,
    decidedByName: null,
    createdAt: '2026-12-02T09:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  };
}

interface Server {
  vendors: VendorRow[];
  quotes: QuoteRow[];
  calls: string[];
  /** The status the next write answers with, for the refusal case. */
  writeStatus?: number;
  writeCode?: string;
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

    if (url.includes('/memberships/me')) return json(200, membership);

    if (!url.includes('/vendors')) return json(404, { error: { code: 'NOT_FOUND' } });

    if (method !== 'GET' && server.writeStatus !== undefined) {
      return json(server.writeStatus, { error: { code: server.writeCode ?? 'FORBIDDEN' } });
    }

    if (url.includes('/vendors/quotes/') && url.endsWith('/decision')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { decision: 'approve' | 'reject' };
      const quoteId = url.split('/vendors/quotes/')[1]?.split('/')[0] ?? '';
      const existing = server.quotes.find((row) => row.id === quoteId);
      if (existing === undefined) return json(404, { error: { code: 'NOT_FOUND' } });

      const decided = quote({
        ...existing,
        status: body.decision === 'approve' ? 'approved' : 'rejected',
        decidedAt: '2026-12-03T09:00:00.000Z',
        decidedByName: 'Ops Manager',
      });
      server.quotes = server.quotes.filter((row) => row.id !== quoteId);
      return json(200, { quote: decided });
    }

    if (method === 'GET' && url.includes('/vendors/quotes')) {
      return json(200, { data: server.quotes.filter((row) => row.status === 'submitted') });
    }

    if (method === 'POST' && url.endsWith('/vendors')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
      const created = vendor({
        id: '01a21d2a-1d58-723f-9edc-5dba74a39099',
        name: body['name'] ?? 'New Firm',
        contactName: body['contactName'] ?? null,
        phone: body['phone'] ?? null,
        email: body['email'] ?? null,
        openWorkOrders: 0,
      });
      server.vendors = [...server.vendors, created];
      return json(201, { vendor: created });
    }

    if (method === 'PATCH') {
      const vendorId = url.split('/vendors/')[1] ?? '';
      const existing = server.vendors.find((row) => row.id === vendorId);
      if (existing === undefined) return json(404, { error: { code: 'NOT_FOUND' } });
      const body = JSON.parse(String(init?.body ?? '{}')) as { isActive?: boolean };
      const updated = { ...existing, isActive: body.isActive ?? existing.isActive };
      server.vendors = server.vendors.map((row) => (row.id === updated.id ? updated : row));
      return json(200, { vendor: updated });
    }

    return json(200, { data: server.vendors });
  });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/vendors']}>
          <VendorsPage />
          <Toaster />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function rowFor(text: string): HTMLElement {
  const row = screen
    .getAllByRole('listitem')
    .find((candidate) => within(candidate).queryByText(text, { exact: false }));
  if (row === undefined) throw new Error(`no row containing ${text}`);
  return row;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('vendor screen', () => {
  it('lists the firms with their counts and contact details', async () => {
    mockServer({ vendors: [vendor()], quotes: [], calls: [] });
    renderPage();

    expect(await screen.findByText('ACME Maintenance')).toBeInTheDocument();
    expect(screen.getByText('2 open work orders')).toBeInTheDocument();
    expect(screen.getByText(/Hassan/)).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Nothing is waiting for approval.')).toBeInTheDocument();
  });

  it('adds a firm through the dialog', async () => {
    const server: Server = { vendors: [], quotes: [], calls: [] };
    mockServer(server);
    renderPage();

    expect(
      await screen.findByText('No vendors yet. Add the first firm you work with.'),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add vendor' }));
    await userEvent.type(screen.getByLabelText(/Firm name/), 'Delta Elevators');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Delta Elevators')).toBeInTheDocument();
    expect(
      server.calls.some((call) => call === `POST /api/v1/organizations/${ORGANIZATION_ID}/vendors`),
    ).toBe(true);
  });

  it('retires a firm without removing its history', async () => {
    const server: Server = { vendors: [vendor()], quotes: [], calls: [] };
    mockServer(server);
    renderPage();

    await screen.findByText('ACME Maintenance');
    const row = rowFor('ACME Maintenance');
    await userEvent.click(within(row).getByRole('button', { name: 'Retire' }));

    expect(await screen.findByText('Retired')).toBeInTheDocument();
    // The row is still there: retiring is not deleting.
    expect(screen.getByText('ACME Maintenance')).toBeInTheDocument();
  });

  it('approves the quote that is waiting, and it leaves the queue', async () => {
    const server: Server = { vendors: [vendor()], quotes: [quote()], calls: [] };
    mockServer(server);
    renderPage();

    expect(await screen.findByText(/ACME Maintenance — 1500.00 EGP/)).toBeInTheDocument();
    expect(screen.getByText(/REQ-000003/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(await screen.findByText('Nothing is waiting for approval.')).toBeInTheDocument();
    expect(
      server.calls.some(
        (call) =>
          call ===
          `POST /api/v1/organizations/${ORGANIZATION_ID}/vendors/quotes/${quote().id}/decision`,
      ),
    ).toBe(true);
  });

  it('says what went wrong when the server refuses', async () => {
    const server: Server = {
      vendors: [vendor()],
      quotes: [quote()],
      calls: [],
      writeStatus: 403,
      writeCode: 'FORBIDDEN',
    };
    mockServer(server);
    renderPage();

    // Wait for the queue itself before reaching for a button inside it. Clicking
    // `findByRole` alone raced the list query: the button can only exist once
    // the quote has rendered, so the assertion is about the refusal, not about
    // how quickly an unrelated query settled.
    expect(await screen.findByText(/ACME Maintenance — 1500.00 EGP/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/permission/i)).toBeInTheDocument();
  });
});
