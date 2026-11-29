import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RequestDetailPage from './request-detail-page';
import RequestsPage from './requests-page';

import { resources } from '@/i18n';

/**
 * The request screens, against a stubbed network (P5-T6).
 *
 * `fetch` is stubbed rather than the api module, so the URL, the query parameters,
 * and the shape the server actually returns are all exercised. The assertions are
 * the five behaviours the plan names: a category is required, photos are capped,
 * a resident has no internal tab, a language switch keeps what was typed, and the
 * timeline renders in order.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';
const PROPERTY_ID = '01a21d2a-1d58-723f-9edc-5dba74a39061';
const CATEGORY_ID = '01a21d2a-1d58-723f-9edc-5dba74a39062';
const REQUEST_ID = '01a21d2a-1d58-723f-9edc-5dba74a39063';

const membership = (systemKey: string) => ({
  data: {
    membershipId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
    status: 'active',
    organization: { id: ORGANIZATION_ID, name: 'Nile Facilities', slug: 'nile' },
    roles: [{ id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: systemKey, systemKey }],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
});

const requestRow = {
  id: REQUEST_ID,
  code: 'REQ-000001',
  title: 'Leaking pipe',
  status: 'pending',
  priority: 'high',
  source: 'web',
  isEmergency: false,
  propertyId: PROPERTY_ID,
  unitId: null,
  categoryId: CATEGORY_ID,
  assetId: null,
  requesterMemberId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
  requesterName: 'Mona',
  version: 1,
  reopenCount: 0,
  closedAt: null,
  cancelledReason: null,
  createdAt: '2026-11-27T09:00:00.000Z',
  updatedAt: '2026-11-27T09:00:00.000Z',
};

interface Stub {
  status: number;
  body?: unknown;
}

interface Call {
  url: string;
  method: string;
}

function mockFetch(routes: Record<string, Stub | ((call: Call) => Stub)>): string[] {
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);

    // Longest match first: `/maintenance-requests` is a prefix of the detail URL.
    const match = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((path) => url.includes(path));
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

function renderAt(ui: React.ReactElement, path = '/app/requests', pattern = '/app/requests') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          {/* A matched route, so `useParams` sees the id: rendering the page bare
              leaves `requestId` undefined and the page waits forever. */}
          <Routes>
            <Route path={pattern} element={ui} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('requests', () => {
  it('refuses to submit without a category', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      '/properties': {
        status: 200,
        body: { data: [{ id: PROPERTY_ID, name: 'Tower' }], nextCursor: null },
      },
      '/categories': { status: 200, body: { data: [] } },
      '/maintenance-requests': { status: 200, body: { data: [], nextCursor: null } },
    });

    const user = userEvent.setup();
    renderAt(<RequestsPage />);

    await user.click(await screen.findByRole('button', { name: /new request/i }));
    await user.type(await screen.findByLabelText(/^Title/), 'Leaking pipe');
    await user.type(screen.getByLabelText(/^What is wrong/), 'Water under the sink.');
    await user.selectOptions(screen.getByLabelText(/^Property/), PROPERTY_ID);
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Choose a category')).toBeInTheDocument();
    expect(calls.some((call) => call.startsWith('POST /api/v1/organizations'))).toBe(false);
  });

  /**
   * Edge Q40: a gas leak must be reportable without first choosing a category.
   *
   * The form described this in a comment for a whole phase while the checkbox it
   * described did not exist — so `isEmergency` was never sent and the "category is
   * required" rule had no exception at all. This asserts the exception is real:
   * ticking it lets the same form submit with no category, and says so on the wire.
   */
  it('lets an emergency through without a category, and sends the flag', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      '/properties': {
        status: 200,
        body: { data: [{ id: PROPERTY_ID, name: 'Tower' }], nextCursor: null },
      },
      '/categories': { status: 200, body: { data: [] } },
      '/maintenance-requests': {
        status: 201,
        body: {
          request: {
            id: 'req-1',
            code: 'REQ-000001',
            title: 'Gas smell',
            status: 'pending',
            priority: 'critical',
            description: 'Smell of gas in the hallway.',
            propertyId: PROPERTY_ID,
            unitId: null,
            categoryId: null,
            requesterMemberId: 'mem-1',
            requesterName: 'Resident',
            isEmergency: true,
          },
          related: [],
        },
      },
      '/activity': { status: 200, body: { data: [], nextCursor: null } },
    });

    const user = userEvent.setup();
    renderAt(<RequestsPage />);

    await user.click(await screen.findByRole('button', { name: /new request/i }));
    await user.type(await screen.findByLabelText(/^Title/), 'Gas smell');
    await user.type(screen.getByLabelText(/^What is wrong/), 'Smell of gas in the hallway.');
    await user.selectOptions(screen.getByLabelText(/^Property/), PROPERTY_ID);

    // Tick the emergency box instead of choosing a category.
    await user.click(screen.getByLabelText(/Emergency/));
    await user.click(screen.getByRole('button', { name: 'Create' }));

    // No "Choose a category" refusal, and the request reached the API.
    await waitFor(() => {
      expect(calls.some((call) => call.startsWith('POST /api/v1/organizations'))).toBe(true);
    });
    expect(screen.queryByText('Choose a category')).not.toBeInTheDocument();
  });

  it('shows a translated reason when the create fails', async () => {
    // The form used to swallow every failure with a comment saying "the caller
    // shows the failure" — and the caller showed nothing, so a 500 looked like a
    // dead button.
    mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      '/properties': {
        status: 200,
        body: { data: [{ id: PROPERTY_ID, name: 'Tower' }], nextCursor: null },
      },
      '/categories': { status: 200, body: { data: [] } },
      '/maintenance-requests': {
        status: 409,
        body: { error: { code: 'STALE_VERSION', message: 'تعارض' } },
      },
    });

    const user = userEvent.setup();
    renderAt(<RequestsPage />);

    await user.click(await screen.findByRole('button', { name: /new request/i }));
    await user.type(await screen.findByLabelText(/^Title/), 'Leaking pipe');
    await user.type(screen.getByLabelText(/^What is wrong/), 'Water under the sink.');
    await user.selectOptions(screen.getByLabelText(/^Property/), PROPERTY_ID);
    await user.click(screen.getByLabelText(/Emergency/));
    await user.click(screen.getByRole('button', { name: 'Create' }));

    const alert = await screen.findByRole('alert');

    // The catalogue's sentence, not the server's Arabic prose and not the code.
    expect(alert).toHaveTextContent(/Somebody else changed this/i);
    expect(alert).not.toHaveTextContent('STALE_VERSION');
  });

  it('caps photos at five and refuses one above five megabytes', async () => {
    const makeFile = (name: string, bytes: number): File =>
      new File([new Uint8Array(bytes)], name, { type: 'image/png' });

    mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      '/properties': {
        status: 200,
        body: { data: [{ id: PROPERTY_ID, name: 'Tower' }], nextCursor: null },
      },
      '/categories': { status: 200, body: { data: [] } },
      '/maintenance-requests': { status: 200, body: { data: [], nextCursor: null } },
    });

    const user = userEvent.setup();
    renderAt(<RequestsPage />);
    await user.click(await screen.findByRole('button', { name: /new request/i }));

    const input = await screen.findByLabelText(/Photos/);

    // One file over the cap is refused by name, and nothing is queued.
    await user.upload(input, makeFile('huge.png', 5 * 1024 * 1024 + 1));
    expect(await screen.findByText(/huge\.png is larger than 5 MB/)).toBeInTheDocument();
    expect(screen.queryByTestId('selected-images')).not.toBeInTheDocument();

    // Six small files at once are refused as a set.
    await user.upload(
      input,
      Array.from({ length: 6 }, (_unused, index) => makeFile(`photo-${index}.png`, 10)),
    );
    expect(await screen.findByText('At most 5 photos.')).toBeInTheDocument();

    // Five are accepted.
    await user.upload(
      input,
      Array.from({ length: 5 }, (_unused, index) => makeFile(`small-${index}.png`, 10)),
    );
    await waitFor(() => {
      expect(screen.getByTestId('selected-images')).toBeInTheDocument();
    });
  });

  it('gives a resident no internal tab', async () => {
    mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      '/maintenance-requests': (call) =>
        call.url.includes('/comments') ||
        call.url.includes('/activity') ||
        call.url.includes('/attachments')
          ? { status: 200, body: { data: [], nextCursor: null } }
          : {
              status: 200,
              body: {
                request: { ...requestRow, description: 'Water under the sink.' },
                related: [],
              },
            },
    });

    renderAt(<RequestDetailPage />, `/app/requests/${REQUEST_ID}`, '/app/requests/:requestId');

    expect(await screen.findByText('Water under the sink.')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /internal notes/i })).not.toBeInTheDocument();
  });

  it('keeps what was typed when the language changes', async () => {
    mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      '/properties': {
        status: 200,
        body: { data: [{ id: PROPERTY_ID, name: 'Tower' }], nextCursor: null },
      },
      '/categories': { status: 200, body: { data: [] } },
      '/maintenance-requests': { status: 200, body: { data: [], nextCursor: null } },
    });

    const user = userEvent.setup();
    renderAt(<RequestsPage />);

    await user.click(await screen.findByRole('button', { name: /new request/i }));
    const title = await screen.findByLabelText(/^Title/);
    await user.type(title, 'Half-written description');

    await i18n.changeLanguage('ar');
    // The field keeps its value: the form is not remounted, and the draft in
    // localStorage is the backup if it ever were (edgeCases Q85).
    await waitFor(() => {
      expect(screen.getByDisplayValue('Half-written description')).toBeInTheDocument();
    });
  });

  it('renders the timeline newest first', async () => {
    const events = [
      {
        id: 'e3',
        requestId: REQUEST_ID,
        type: 'comment',
        actorMemberId: null,
        actorName: 'Mona',
        data: {},
        createdAt: '2026-11-27T12:00:00.000Z',
      },
      {
        id: 'e2',
        requestId: REQUEST_ID,
        type: 'updated',
        actorMemberId: null,
        actorName: 'Mona',
        data: { changes: {} },
        createdAt: '2026-11-27T11:00:00.000Z',
      },
      {
        id: 'e1',
        requestId: REQUEST_ID,
        type: 'created',
        actorMemberId: null,
        actorName: 'Mona',
        data: {},
        createdAt: '2026-11-27T09:00:00.000Z',
      },
    ];

    mockFetch({
      '/memberships/me': { status: 200, body: membership('manager') },
      '/maintenance-requests': (call) => {
        if (call.url.includes('/activity'))
          return { status: 200, body: { data: events, nextCursor: null } };
        if (call.url.includes('/comments') || call.url.includes('/attachments')) {
          return { status: 200, body: { data: [], nextCursor: null } };
        }
        return {
          status: 200,
          body: { request: { ...requestRow, description: 'Water under the sink.' }, related: [] },
        };
      },
    });

    renderAt(<RequestDetailPage />, `/app/requests/${REQUEST_ID}`, '/app/requests/:requestId');

    const timeline = await screen.findByTestId('timeline');
    const entries = Array.from(timeline.querySelectorAll('li')).map(
      (item) => item.textContent ?? '',
    );

    expect(entries).toHaveLength(3);
    expect(entries[0]).toContain('New comment');
    expect(entries[2]).toContain('Request raised');

    // A manager also gets the internal tab, which the resident did not.
    expect(screen.getByRole('tab', { name: /internal notes/i })).toBeInTheDocument();
  });
});
