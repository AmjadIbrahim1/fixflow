import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import DashboardPage from './dashboard-page';

import type { OverdueRow } from '../sla/sla-api';
import type { DashboardMetrics } from './dashboard-api';

import { resources } from '@/i18n';

/**
 * The operations dashboard (P9-T2), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module so the page is exercised end to end:
 * the tenant id has to come from `/memberships/me`, the numbers from the dashboard
 * endpoint, and the overdue table from the queue — three requests that a page-level
 * mock would have quietly collapsed into one.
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
    roles: [{ id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: 'Manager', systemKey: 'manager' }],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
};

/** Thirty zero-filled days ending on the day the payload says it was computed. */
function trend(counts: number[] = []): DashboardMetrics['resolutionTrend'] {
  return Array.from({ length: 30 }, (_, index) => {
    const day = new Date(Date.UTC(2026, 10, 1 + index));
    return {
      date: day.toISOString().slice(0, 10),
      count: counts[index] ?? 0,
    };
  });
}

/** A payload with real numbers in every field, so a card reading the wrong one fails. */
function metrics(overrides: Partial<DashboardMetrics> = {}): DashboardMetrics {
  return {
    generatedAt: '2026-11-30T09:00:00.000Z',
    openByStatus: { pending: 2, assigned: 1, in_progress: 3, waiting_parts: 1 },
    openTotal: 7,
    overdueSla: 3,
    criticalOpen: 1,
    unassignedWorkOrders: 2,
    workload: [
      { memberId: '01a21d2a-1d58-723f-9edc-5dba74a39070', name: 'Hana Fathy', openOrders: 4 },
      { memberId: '01a21d2a-1d58-723f-9edc-5dba74a39071', name: 'Omar Adel', openOrders: 2 },
    ],
    resolutionTrend: trend([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1,
    ]),
    resolvedLast7Days: 5,
    resolvedLast30Days: 12,
    ...overrides,
  };
}

function overdueRow(code: string, title: string): OverdueRow {
  const due = new Date(Date.now() - 3 * 3_600_000).toISOString();
  return {
    requestId: `01a21d2a-1d58-723f-9edc-5dba74a3${code.slice(-4)}`,
    requestCode: code,
    requestTitle: title,
    requestStatus: 'in_progress',
    requestPriority: 'critical',
    sla: {
      state: 'breached',
      policyVersion: 1,
      responseDueAt: due,
      responseMetAt: null,
      resolutionDueAt: due,
      completedAt: null,
      pausedAt: null,
      pausedTotalSeconds: 0,
      breachedAt: due,
      escalationLevel: 1,
      responseMissed: true,
    },
  };
}

interface Server {
  payload: DashboardMetrics | { status: number };
  queue: OverdueRow[] | { status: number };
  calls: string[];
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockServer(server: Server): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    server.calls.push(url);

    if (url.includes('/memberships/me')) return json(200, membership);

    if (url.includes('/dashboard')) {
      if ('status' in server.payload) {
        return json(server.payload.status, {
          error: { code: 'FORBIDDEN', message: 'Forbidden' },
        });
      }
      return json(200, server.payload);
    }

    if (url.includes('/sla/overdue')) {
      if ('status' in server.queue) {
        return json(server.queue.status, { error: { code: 'FORBIDDEN', message: 'Forbidden' } });
      }
      return json(200, { data: server.queue });
    }

    return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/dashboard']}>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  return i18n.changeLanguage('en');
});

describe('dashboard KPI cards', () => {
  it('renders every number from the API payload, not a placeholder', async () => {
    const server: Server = { payload: metrics(), queue: [], calls: [] };
    mockServer(server);
    renderPage();

    const expected: Array<[string, string]> = [
      ['kpi-openTotal', '7'],
      ['kpi-overdue', '3'],
      ['kpi-critical', '1'],
      ['kpi-unassigned', '2'],
      ['kpi-resolved7', '5'],
      ['kpi-resolved30', '12'],
    ];

    for (const [testId, value] of expected) {
      const card = await screen.findByTestId(testId);
      expect(within(card).getByText(value)).toBeInTheDocument();
    }

    // The tenant id travels in the path, so a page reading the wrong organization is
    // a failing assertion rather than a silent empty dashboard.
    expect(
      server.calls.some((url) => url.includes(`/organizations/${ORGANIZATION_ID}/dashboard`)),
    ).toBe(true);
  });

  it('describes what the overdue card counts', async () => {
    // The card counts broken promises (response or resolution); the table below lists
    // resolution lateness only. The distinction is product behaviour, so the screen
    // says it out loud instead of leaving two different numbers unexplained.
    mockServer({ payload: metrics(), queue: [], calls: [] });
    renderPage();

    const card = await screen.findByTestId('kpi-overdue');
    expect(within(card).getByText(/response or resolution target/i)).toBeInTheDocument();
  });
});

describe('dashboard sections', () => {
  it('renders the status distribution with counts from the payload', async () => {
    mockServer({ payload: metrics(), queue: [], calls: [] });
    renderPage();

    expect((await screen.findByTestId('status-pending')).textContent).toContain('2');
    expect(screen.getByTestId('status-assigned').textContent).toContain('1');
    expect(screen.getByTestId('status-in_progress').textContent).toContain('3');
    expect(screen.getByTestId('status-waiting_parts').textContent).toContain('1');

    // Shares are computed from the same payload: 3 of 7 is 43%.
    expect(screen.getByTestId('status-in_progress').textContent).toContain('43');
  });

  it('lists the workload busiest first with the numbers the API sent', async () => {
    mockServer({ payload: metrics(), queue: [], calls: [] });
    renderPage();

    const list = await screen.findByTestId('workload-list');
    const rows = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');

    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Hana Fathy');
    expect(rows[0]).toContain('4');
    expect(rows[1]).toContain('Omar Adel');
    expect(rows[1]).toContain('2');
  });

  it('renders the overdue table from the queue, not from a fabricated row', async () => {
    mockServer({
      payload: metrics(),
      queue: [overdueRow('REQ-0001', 'Leaking pipe in the garage')],
      calls: [],
    });
    renderPage();

    const table = await screen.findByTestId('overdue-table');
    expect(within(table).getByText('REQ-0001')).toBeInTheDocument();
    expect(within(table).getByText('Leaking pipe in the garage')).toBeInTheDocument();
  });

  it('says the queue is unavailable when the role cannot read it', async () => {
    // `report.view` and `request.view_all` are different grants. A custom role may hold
    // one without the other, and the dashboard must still show its own numbers rather
    // than failing as a whole.
    mockServer({ payload: metrics(), queue: { status: 403 }, calls: [] });
    renderPage();

    expect(await screen.findByTestId('kpi-openTotal')).toBeInTheDocument();
    expect(await screen.findByText(/cannot read the queue/i)).toBeInTheDocument();
  });
});

describe('dashboard chart accessibility', () => {
  it('summarises the trend in text and a readable table', async () => {
    // The SVG is not readable. A screen reader gets the sentence and a table of the
    // same points, which is also what a screenshot-only reviewer can check.
    mockServer({ payload: metrics(), queue: [], calls: [] });
    renderPage();

    expect(await screen.findByText(/5 requests resolved in the last 7 days/i)).toBeInTheDocument();

    const table = screen.getByTestId('trend-table');
    expect(within(table).getAllByRole('row')).toHaveLength(8); // header + 7 days
  });
});

describe('dashboard states', () => {
  it('shows an empty state when the tenant has no activity', async () => {
    mockServer({
      payload: metrics({
        openByStatus: { pending: 0, assigned: 0, in_progress: 0, waiting_parts: 0 },
        openTotal: 0,
        overdueSla: 0,
        criticalOpen: 0,
        unassignedWorkOrders: 0,
        workload: [],
        resolutionTrend: trend(),
        resolvedLast7Days: 0,
        resolvedLast30Days: 0,
      }),
      queue: [],
      calls: [],
    });
    renderPage();

    expect(await screen.findByText('Nothing has happened yet')).toBeInTheDocument();
    // The zeros stay on screen: a dashboard that hides them looks broken, and "0" is
    // the honest answer.
    expect(within(screen.getByTestId('kpi-openTotal')).getByText('0')).toBeInTheDocument();
    // Nothing to chart, so no chart is drawn — an empty axis is not a trend.
    expect(screen.queryByTestId('trend-table')).not.toBeInTheDocument();
  });

  it('explains a role refusal instead of showing a generic failure', async () => {
    mockServer({ payload: { status: 403 }, queue: { status: 403 }, calls: [] });
    renderPage();

    expect(await screen.findByText(/for operations staff/i)).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  it('offers a retry when the dashboard request fails', async () => {
    mockServer({ payload: { status: 500 }, queue: [], calls: [] });
    renderPage();

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });
});
