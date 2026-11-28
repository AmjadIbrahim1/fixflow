import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PropertiesPage from './properties-page';

import { resources } from '@/i18n';

/**
 * The property list, against a stubbed network (P4-T4).
 *
 * `fetch` is stubbed rather than the api module, for the same reason the auth
 * suite does it: the real client, the real hooks, and the real query cache run, so
 * a wrong URL, a filter that never reaches the server, or an invalidation that
 * does not happen fails here rather than in a browser someone has to click
 * through.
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

const gizaPark = {
  id: '01a21d2a-1d58-723f-9edc-5dba74a39062',
  name: 'Giza Park',
  code: 'GP-1',
  address: null,
  city: 'Giza',
  deletedAt: null,
  createdAt: '2026-11-27T10:00:00.000Z',
};

interface Stub {
  status: number;
  body?: unknown;
}

/** What a stubbed route is told about the call it is answering. */
interface Call {
  url: string;
  method: string;
}

/**
 * Routes by URL substring, with the method available to the handler.
 *
 * The method matters here: `POST …/properties` and `GET …/properties` share a
 * path, and a stub keyed on the path alone would answer the create with a list.
 */
function mockFetch(routes: Record<string, Stub | ((call: Call) => Stub)>): string[] {
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);

    const match = Object.keys(routes).find((path) => url.includes(path));
    if (match === undefined) throw new Error(`unexpected request: ${method} ${url}`);

    const entry = routes[match];
    if (entry === undefined) throw new Error(`unexpected request: ${method} ${url}`);
    const stub = typeof entry === 'function' ? entry({ url, method }) : entry;
    return new Response(stub.body === undefined ? null : JSON.stringify(stub.body), {
      status: stub.status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return calls;
}

function renderPage() {
  // A no-retry client: the production one retries server errors with backoff,
  // which is right in the app and would turn every error-state assertion here into
  // a race. The retry policy itself is covered by `lib/query-client.test.ts`.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/properties']}>
          <PropertiesPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('properties list', () => {
  it('renders the rows the API returned', async () => {
    mockFetch({
      '/memberships/me': { status: 200, body: membership },
      '/properties': {
        status: 200,
        body: { data: [nileTower, gizaPark], nextCursor: null },
      },
    });

    renderPage();

    expect(await screen.findByText('Nile Tower')).toBeInTheDocument();
    expect(screen.getByText('Giza Park')).toBeInTheDocument();
    expect(screen.getByText('NT-1')).toBeInTheDocument();
  });

  it('sends the city filter to the server instead of filtering the loaded page', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership },
      '/properties': (call) =>
        call.url.includes('city=Cairo')
          ? { status: 200, body: { data: [nileTower], nextCursor: null } }
          : { status: 200, body: { data: [nileTower, gizaPark], nextCursor: null } },
    });

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Giza Park')).toBeInTheDocument();

    await user.type(screen.getByLabelText('City'), 'Cairo');
    await user.click(screen.getByRole('button', { name: 'Filter' }));

    await waitFor(() => {
      expect(screen.queryByText('Giza Park')).not.toBeInTheDocument();
    });
    // The filter is a query parameter, not a client-side `filter()`: a paginated
    // list filtered in the browser would only search the rows already loaded.
    expect(calls.some((url) => url.includes('city=Cairo'))).toBe(true);
  });

  it('creates a property and refreshes the list', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership },
      '/properties': (call) =>
        call.method === 'POST'
          ? { status: 201, body: gizaPark }
          : { status: 200, body: { data: [nileTower], nextCursor: null } },
    });

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Nile Tower')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /new property/i }));
    await user.type(screen.getByLabelText(/^Name/), 'Giza Park');
    await user.type(screen.getByLabelText(/^Code/), 'GP-1');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      const propertyCalls = calls.filter((call) => call.includes('/properties'));
      // One GET before, one POST, and at least one GET after the invalidation.
      expect(propertyCalls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
      expect(propertyCalls.filter((call) => call.startsWith('GET')).length).toBeGreaterThanOrEqual(
        2,
      );
    });
  });

  it('shows the empty message when there are no properties', async () => {
    mockFetch({
      '/memberships/me': { status: 200, body: membership },
      '/properties': { status: 200, body: { data: [], nextCursor: null } },
    });

    renderPage();

    expect(await screen.findByText('No properties yet')).toBeInTheDocument();
    expect(screen.getByText(/add your first property/i)).toBeInTheDocument();
  });

  it('shows an error state with a retry rather than an empty list', async () => {
    mockFetch({
      '/memberships/me': { status: 200, body: membership },
      '/properties': { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'boom' } } },
    });

    renderPage();

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
