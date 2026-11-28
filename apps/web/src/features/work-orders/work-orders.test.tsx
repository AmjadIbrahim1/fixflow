import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import WorkOrderDetailPage from './work-order-detail-page';
import WorkOrdersPage from './work-orders-page';

import type { WorkOrderSummary } from './work-orders-api';

import { resources } from '@/i18n';

/**
 * The technician workspace (P6-T5).
 *
 * `fetch` is stubbed rather than the api module, so the path the queue actually
 * calls (`/me/work-orders`, not the board), the request bodies, and the permission
 * gating are all exercised.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';
const REQUEST_ID = '01a21d2a-1d58-723f-9edc-5dba74a39063';
const WORK_ORDER_ID = '01a21d2a-1d58-723f-9edc-5dba74a39070';
const OTHER_WORK_ORDER_ID = '01a21d2a-1d58-723f-9edc-5dba74a39071';
const TASK_ID = '01a21d2a-1d58-723f-9edc-5dba74a39072';

const membership = (systemKey: string) => ({
  data: {
    membershipId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
    status: 'active',
    organization: { id: ORGANIZATION_ID, name: 'Nile Facilities', slug: 'nile' },
    roles: [{ id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: systemKey, systemKey }],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
});

function summary(overrides: Partial<WorkOrderSummary> & { id: string; title: string }) {
  return {
    requestId: REQUEST_ID,
    requestCode: 'REQ-000001',
    requestTitle: 'Leaking pipe',
    requestPriority: 'high' as const,
    status: 'assigned' as const,
    scheduledAt: null,
    startedAt: null,
    completedAt: null,
    version: 1,
    assignmentCount: 1,
    taskCount: 2,
    tasksDone: 0,
    createdAt: '2026-11-27T09:00:00.000Z',
    updatedAt: '2026-11-27T09:00:00.000Z',
    ...overrides,
  };
}

function detail() {
  return {
    workOrder: {
      ...summary({ id: WORK_ORDER_ID, title: 'Replace the valve' }),
      status: 'in_progress' as const,
      assignments: [
        {
          id: '01a21d2a-1d58-723f-9edc-5dba74a39073',
          memberId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
          memberName: 'Kareem',
          role: 'lead' as const,
          assignedAt: '2026-11-27T09:00:00.000Z',
          respondedAt: null,
          unassignedAt: null,
        },
      ],
      tasks: [
        {
          id: TASK_ID,
          position: 0,
          label: 'Shut the riser',
          done: false,
          doneByMemberId: null,
          doneAt: null,
        },
      ],
      logs: [],
    },
    request: {
      id: REQUEST_ID,
      code: 'REQ-000001',
      title: 'Leaking pipe',
      description: 'Water under the sink in unit 12.',
      status: 'in_progress',
      priority: 'high' as const,
      propertyId: '01a21d2a-1d58-723f-9edc-5dba74a39061',
      unitId: null,
      requesterName: 'Mona',
    },
  };
}

interface Stub {
  status: number;
  body?: unknown;
}

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function mockFetch(routes: Record<string, Stub | ((call: Call) => Stub)>): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const raw = init?.body;
    const body: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const call = { url, method, body };
    calls.push(call);

    const match = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((path) => url.includes(path));
    const entry = match === undefined ? undefined : routes[match];
    if (entry === undefined) throw new Error(`unexpected request: ${method} ${url}`);

    const stub = typeof entry === 'function' ? entry(call) : entry;
    return new Response(stub.body === undefined ? null : JSON.stringify(stub.body), {
      status: stub.status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return calls;
}

function renderAt(
  ui: React.ReactElement,
  path: string,
  pattern: string,
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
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

describe('technician workspace', () => {
  it('asks for my own work, and groups it by what needs attention first', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership('technician') },
      '/me/work-orders': {
        status: 200,
        body: {
          data: [
            summary({
              id: WORK_ORDER_ID,
              title: 'Replace the valve',
              scheduledAt: '2026-01-01T09:00:00.000Z',
            }),
            summary({
              id: OTHER_WORK_ORDER_ID,
              title: 'Repaint the stairwell',
              status: 'in_progress',
            }),
          ],
          nextCursor: null,
        },
      },
    });

    renderAt(<WorkOrdersPage />, '/app/work-orders', '/app/work-orders');

    expect(await screen.findByText('Replace the valve')).toBeInTheDocument();
    expect(await screen.findByText('Repaint the stairwell')).toBeInTheDocument();

    // The queue is the server's answer to "mine", not the board filtered by a flag.
    expect(calls.some((call) => call.url.includes('/me/work-orders'))).toBe(true);
    expect(
      calls.filter(
        (call) => call.url.includes('/work-orders') && !call.url.includes('/me/work-orders'),
      ),
    ).toEqual([]);

    // A past scheduled time lands in Overdue; a started job in In progress.
    const overdue = screen.getByTestId('group-overdue');
    expect(within(overdue).getByText('Replace the valve')).toBeInTheDocument();
    expect(within(overdue).queryByText('Repaint the stairwell')).not.toBeInTheDocument();

    const inProgress = screen.getByTestId('group-inProgress');
    expect(within(inProgress).getByText('Repaint the stairwell')).toBeInTheDocument();
  });

  it('persists a checklist tick', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership('technician') },
      [`/work-orders/${WORK_ORDER_ID}/tasks/${TASK_ID}`]: () => ({
        status: 200,
        body: detail(),
      }),
      [`/work-orders/${WORK_ORDER_ID}`]: { status: 200, body: detail() },
    });

    const user = userEvent.setup();
    renderAt(
      <WorkOrderDetailPage />,
      `/app/work-orders/${WORK_ORDER_ID}`,
      '/app/work-orders/:workOrderId',
    );

    await user.click(await screen.findByRole('checkbox', { name: /Shut the riser/ }));

    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH');
      expect(patch).toBeDefined();
      expect(patch?.url).toContain(`/work-orders/${WORK_ORDER_ID}/tasks/${TASK_ID}`);
      expect(patch?.body).toEqual({ done: true });
    });
  });

  it('disables the status actions for a role that cannot work an order', async () => {
    mockFetch({
      '/memberships/me': { status: 200, body: membership('resident') },
      [`/work-orders/${WORK_ORDER_ID}`]: { status: 200, body: detail() },
    });

    renderAt(
      <WorkOrderDetailPage />,
      `/app/work-orders/${WORK_ORDER_ID}`,
      '/app/work-orders/:workOrderId',
    );

    expect(await screen.findByRole('button', { name: 'Start work' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
    expect(screen.getByText(/cannot change a work order/i)).toBeInTheDocument();
  });

  it('refuses a work log with no minutes', async () => {
    const calls = mockFetch({
      '/memberships/me': { status: 200, body: membership('technician') },
      '/logs': { status: 201, body: detail() },
      [`/work-orders/${WORK_ORDER_ID}`]: { status: 200, body: detail() },
    });

    const user = userEvent.setup();
    renderAt(
      <WorkOrderDetailPage />,
      `/app/work-orders/${WORK_ORDER_ID}`,
      '/app/work-orders/:workOrderId',
    );

    await user.click(await screen.findByRole('button', { name: 'Add entry' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/at least one minute/i);
    expect(calls.some((call) => call.url.includes('/logs'))).toBe(false);
  });
});
