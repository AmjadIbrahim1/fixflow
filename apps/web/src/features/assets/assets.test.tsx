import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AssetsPage from './assets-page';

import type { AssetSummary } from './assets-api';

import { resources } from '@/i18n';

/**
 * The asset inventory, against a stubbed network (P4-T3's API).
 *
 * `fetch` is stubbed rather than the api module, and the stub keeps its own rows:
 * a create or a retire changes the data the next list request answers with, so an
 * invalidation that never happens shows up as a table that did not change.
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

const nileTower = {
  id: '01a21d2a-1d58-723f-9edc-5dba74a39061',
  name: 'Nile Tower',
  code: 'NT-1',
  address: null,
  city: 'Cairo',
  deletedAt: null,
  createdAt: '2026-11-27T09:00:00.000Z',
};

function asset(overrides: Partial<AssetSummary> = {}): AssetSummary {
  return {
    id: '01a21d2a-1d58-723f-9edc-5dba74a39070',
    propertyId: nileTower.id,
    unitId: null,
    category: 'Elevator',
    name: 'Lift 1',
    serial: 'SN-LIFT',
    installedAt: null,
    status: 'active',
    deletedAt: null,
    createdAt: '2026-11-27T09:00:00.000Z',
    ...overrides,
  };
}

interface Server {
  rows: AssetSummary[];
  calls: string[];
  created: Record<string, unknown>[];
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
    if (url.includes('/properties')) return json(200, { data: [nileTower], nextCursor: null });

    if (url.includes('/retire')) {
      const assetId = url.split('/assets/')[1]?.split('/')[0] ?? '';
      server.rows = server.rows.map((row) =>
        row.id === assetId ? { ...row, status: 'retired' } : row,
      );
      return json(
        200,
        server.rows.find((row) => row.id === assetId),
      );
    }

    if (method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      server.created.push(body);
      const created = asset({
        id: '01a21d2a-1d58-723f-9edc-5dba74a39071',
        name: String(body['name']),
        category: String(body['category']),
        serial: body['serial'] === undefined ? null : String(body['serial']),
      });
      server.rows = [created, ...server.rows];
      return json(201, created);
    }

    // The client builds a relative URL, so this reads the parameter directly rather
    // than handing `/api/v1/...` to `new URL`.
    const q = /[?&]q=([^&]*)/.exec(url)?.[1];
    const needle = q === undefined ? null : decodeURIComponent(q).toLowerCase();
    const data =
      needle === null
        ? server.rows
        : server.rows.filter((row) => row.name.toLowerCase().includes(needle));
    return json(200, { data, nextCursor: null });
  });
}

function renderPage() {
  // No retries: the production client backs off on server errors, which is right in
  // the app and would turn the error assertions into a race.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/assets']}>
          <AssetsPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/** The table row whose text contains `text`. */
function rowWith(text: string): HTMLElement {
  const row = screen.getAllByRole('row').find((candidate) => within(candidate).queryByText(text));
  if (row === undefined) throw new Error(`no row contains "${text}"`);
  return row;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('assets list', () => {
  it('renders the rows with their property name and status', async () => {
    mockServer({
      rows: [asset(), asset({ id: 'pump', name: 'Pump', category: 'Plumbing', status: 'retired' })],
      calls: [],
      created: [],
    });

    renderPage();

    expect(await screen.findByText('Lift 1')).toBeInTheDocument();
    expect(within(rowWith('Lift 1')).getByText('Nile Tower')).toBeInTheDocument();
    expect(rowWith('Lift 1')).toHaveTextContent('In service');
    expect(rowWith('Pump')).toHaveTextContent('Retired');
    // A retired asset offers no retire action; there is nothing left to do to it.
    expect(screen.queryByRole('button', { name: 'Retire Pump' })).not.toBeInTheDocument();
  });

  it('sends the search to the server instead of filtering the loaded page', async () => {
    const server: Server = {
      rows: [asset(), asset({ id: 'pump', name: 'Pump' })],
      calls: [],
      created: [],
    };
    mockServer(server);

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Lift 1')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search by name, serial, or category'), 'Pump');
    await user.click(screen.getByRole('button', { name: 'Filter' }));

    await waitFor(() => {
      expect(screen.queryByText('Lift 1')).not.toBeInTheDocument();
    });
    // A filter applied in the browser would only search the rows already loaded.
    expect(server.calls.some((call) => call.includes('q=Pump'))).toBe(true);
  });

  it('creates an asset under the chosen property and refreshes the list', async () => {
    const server: Server = { rows: [asset()], calls: [], created: [] };
    mockServer(server);

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Lift 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /new asset/i }));
    await user.type(screen.getByLabelText(/^Name/), 'Chiller');
    await user.type(screen.getByLabelText(/^Category/), 'HVAC');
    await user.selectOptions(screen.getByLabelText(/^Property/), nileTower.id);
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Chiller')).toBeInTheDocument();
    expect(server.created[0]).toMatchObject({
      name: 'Chiller',
      category: 'HVAC',
      propertyId: nileTower.id,
    });
  });

  it('retires an asset without deleting it, and the row stays on screen', async () => {
    const server: Server = { rows: [asset()], calls: [], created: [] };
    mockServer(server);

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Lift 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retire Lift 1' }));

    await waitFor(() => {
      expect(rowWith('Lift 1')).toHaveTextContent('Retired');
    });
    expect(server.calls.some((call) => call.includes('/retire'))).toBe(true);
    // The row is still listed: retiring takes the asset out of the pickers used to
    // open new work, not out of the inventory.
    expect(screen.getByText('Lift 1')).toBeInTheDocument();
  });

  it('shows the empty message rather than an empty table', async () => {
    mockServer({ rows: [], calls: [], created: [] });

    renderPage();

    expect(await screen.findByText('No assets yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
