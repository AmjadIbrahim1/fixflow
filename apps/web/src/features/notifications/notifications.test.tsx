import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationBell } from './notification-bell';
import NotificationPreferencesPage from './notification-preferences-page';
import NotificationsPage from './notifications-page';

import { queryKeysForEvent, useRealtimeInvalidation } from '@/hooks/realtime-invalidation';
import { setRealtimeClientFactory } from '@/hooks/use-socket';
import { resources } from '@/i18n';
import { createRealtimeClient, type RealtimeSocket } from '@/lib/socket';

/**
 * The bell, the invalidation bridge and the preferences screen (P8-T5).
 *
 * The socket here is real code over a fake transport: `createRealtimeClient` is
 * the same object the app builds, so firing `'connect'` or an event on the fake
 * drives the ticket callback, the status machine and the event dispatch exactly as
 * a server would. The assertions are the ones the plan names — the count, the
 * clearing of it, the targeted invalidation and the reconnect — plus the tenant
 * filter that keeps a stray event from touching another organization's cache.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';
const OTHER_ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a39999';
const REQUEST_ID = '01a21d2a-1d58-723f-9edc-5dba74a39063';

/** The parts of a socket.io client `createRealtimeClient` actually uses. */
class FakeSocket implements RealtimeSocket {
  connected = false;
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  on(event: string, listener: (...args: unknown[]) => void): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
  }

  off(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(): void {
    // `request.subscribe` is covered by socket.test.ts; nothing here joins a room.
  }

  disconnect(): void {
    this.connected = false;
  }

  fire(event: string, ...args: unknown[]): void {
    if (event === 'connect') this.connected = true;
    if (event === 'disconnect') this.connected = false;
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

/**
 * Delivers a socket event inside `act`.
 *
 * A status change or an event lands in a React state update through
 * `useSyncExternalStore`, so firing one outside `act` is an update React cannot
 * batch — the tests would still pass, with a wall of warnings that would hide a
 * real one later.
 */
function fire(socket: FakeSocket, event: string, ...args: unknown[]): void {
  act(() => {
    socket.fire(event, ...args);
  });
}

interface Row {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
}

interface Server {
  unread: number;
  rows: Row[];
  readAllCalls: number;
  patchBody: unknown;
  preferences: Array<{ type: string; channel: string; enabled: boolean }>;
  listFails?: boolean;
}

function notification(overrides: Partial<Row> = {}): Row {
  return {
    id: `n-${Math.random().toString(16).slice(2)}`,
    type: 'request_status_changed',
    payload: { requestId: REQUEST_ID, status: 'in_progress' },
    readAt: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function membership() {
  return {
    data: {
      membershipId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
      status: 'active',
      organization: { id: ORGANIZATION_ID, name: 'Nile Facilities', slug: 'nile' },
      roles: [{ id: 'r-1', name: 'Admin', systemKey: 'org_admin' }],
      joinedAt: '2026-11-27T09:00:00.000Z',
    },
  };
}

function mockApi(server: Server): string[] {
  const calls: string[] = [];

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);

    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url.includes('/memberships/me')) return json(200, membership());

    if (url.includes('/notifications/unread-count')) {
      return json(200, { count: server.unread });
    }

    if (url.includes('/notifications/read-all') && method === 'POST') {
      server.readAllCalls += 1;
      const read = server.unread;
      server.unread = 0;
      server.rows = server.rows.map((row) => ({ ...row, readAt: row.readAt ?? 'now' }));
      return json(200, { read });
    }

    if (url.includes('/notifications/') && url.endsWith('/read') && method === 'POST') {
      const id = url.split('/notifications/')[1]?.split('/')[0] ?? '';
      server.rows = server.rows.map((row) => (row.id === id ? { ...row, readAt: 'now' } : row));
      server.unread = Math.max(0, server.unread - 1);
      return json(200, { id, readAt: '2026-11-30T08:00:00.000Z' });
    }

    if (url.includes('/notification-preferences')) {
      if (method === 'PATCH') {
        server.patchBody = JSON.parse(String(init?.body ?? '{}'));
        server.preferences = (
          server.patchBody as { preferences: Server['preferences'] }
        ).preferences;
      }
      return json(200, { data: server.preferences });
    }

    if (url.includes('/notifications')) {
      if (server.listFails === true) {
        return json(500, { error: { code: 'INTERNAL_ERROR', message: 'boom' } });
      }

      // Mirror the endpoint's two meaningful query parameters so a test can tell
      // "the panel asked for eight" from "the server happened to return eight".
      const parsed = new URL(url, 'http://localhost');
      const limit = Number(parsed.searchParams.get('limit') ?? '100');
      const unread = parsed.searchParams.get('unread') === 'true';
      const rows = server.rows
        .filter((row) => !unread || row.readAt === null)
        .slice(0, Number.isFinite(limit) ? limit : 100);
      return json(200, { data: rows, nextCursor: null });
    }

    throw new Error(`unexpected request: ${method} ${url}`);
  });

  return calls;
}

interface Harness {
  socket: FakeSocket;
  queryClient: QueryClient;
  calls: string[];
}

/**
 * Renders the shell's realtime wiring plus the bell.
 *
 * No `Router` route for `/app/notifications` is registered: the links only need to
 * resolve, and a test that navigated to them would be testing the router instead.
 */
function renderBell(server: Server): Harness {
  const socket = new FakeSocket();
  const client = createRealtimeClient({
    socketFactory: () => socket,
    getTicket: async () => 'ticket-1',
  });
  setRealtimeClientFactory(() => client);

  const calls = mockApi(server);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  function HarnessComponent() {
    useRealtimeInvalidation();
    return <NotificationBell />;
  }

  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/dashboard']}>
          <HarnessComponent />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

  return { socket, queryClient, calls };
}

/**
 * Waits until the shell knows which tenant it is in.
 *
 * The invalidation hook unsubscribes and resubscribes when the active organization
 * resolves, and the bell's own count query only starts then — so a socket event
 * fired before this point would reach a listener that does not exist yet, and the
 * test would be asserting on timing rather than on the mapping.
 */
async function waitForTenant(calls: string[]): Promise<void> {
  await waitFor(() => {
    expect(calls.some((call) => call.includes('/notifications/unread-count'))).toBe(true);
  });
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('notification bell', () => {
  it('renders the unread count and lists the inbox when opened', async () => {
    const { socket, calls } = renderBell({
      unread: 2,
      rows: [
        notification({ type: 'request_comment', payload: { requestId: REQUEST_ID } }),
        notification({ type: 'sla_breached', payload: { requestId: REQUEST_ID } }),
      ],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    // The count comes from its own endpoint, not from the list length: the list is
    // paginated, the badge is not.
    expect(await screen.findByTestId('unread-badge')).toHaveTextContent('2');

    await userEvent.setup().click(screen.getByTestId('notification-bell'));

    expect(await screen.findByText('New comment')).toBeInTheDocument();
    expect(screen.getByText('Service level breached')).toBeInTheDocument();
  });

  it('shows a load failure as an error, not as an empty inbox', async () => {
    const { socket, calls } = renderBell({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
      listFails: true,
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    const user = userEvent.setup();
    await user.click(await screen.findByTestId('notification-bell'));

    // Before the fix this fell into `rows.length === 0` and claimed "No
    // notifications yet", hiding a server failure behind a false empty state.
    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('No notifications yet')).not.toBeInTheDocument();
  });

  it('marks one row read and decrements the badge by exactly one', async () => {
    const server: Server = {
      unread: 2,
      rows: [
        // No link: opening it marks the row read without navigating away, which
        // is what makes the count assertion possible in this harness.
        notification({ type: 'sla_breached', payload: {} }),
        notification({ type: 'request_comment', payload: { requestId: REQUEST_ID } }),
      ],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    };
    const { socket, calls } = renderBell(server);
    fire(socket, 'connect');
    await waitForTenant(calls);

    const user = userEvent.setup();
    await user.click(await screen.findByTestId('notification-bell'));
    expect(await screen.findByTestId('unread-badge')).toHaveTextContent('2');

    const [first] = screen.getAllByTestId('notification-item');
    await user.click(first as HTMLElement);

    // Reading a row is not local state: the POST runs, the count is re-read, and
    // the badge is the endpoint's answer rather than `count - 1` on the client.
    await waitFor(() => {
      expect(screen.getByTestId('unread-badge')).toHaveTextContent('1');
    });
    expect(server.unread).toBe(1);
  });

  it('clears the badge when everything is marked read', async () => {
    const server: Server = {
      unread: 3,
      rows: [notification(), notification({ type: 'work_order_assigned' })],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    };
    const { socket, calls } = renderBell(server);
    fire(socket, 'connect');
    await waitForTenant(calls);

    const user = userEvent.setup();
    await user.click(await screen.findByTestId('notification-bell'));
    await user.click(screen.getByRole('button', { name: /mark all as read/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('unread-badge')).not.toBeInTheDocument();
    });
    expect(server.readAllCalls).toBe(1);
  });
});

describe('realtime invalidation', () => {
  it('refreshes the parent request queue and timeline for work-order events', () => {
    for (const event of ['workorder.assigned', 'workorder.status_changed'] as const) {
      const keys = queryKeysForEvent(event, { requestId: REQUEST_ID }, ORGANIZATION_ID);

      // Both paths call syncRequestStatus, which can change the request status and
      // always writes an activity row. Refreshing only the work-order cache left
      // the queue and timeline stale in every other tab.
      expect(keys).toContainEqual(['requests', ORGANIZATION_ID, 'list']);
      expect(keys).toContainEqual(['requests', ORGANIZATION_ID, 'activity', REQUEST_ID]);
      expect(keys).toContainEqual(['requests', ORGANIZATION_ID, 'detail', REQUEST_ID]);
    }
  });

  it('refreshes the request timeline when the scanner records an escalation', () => {
    const keys = queryKeysForEvent('sla.breached', { requestId: REQUEST_ID }, ORGANIZATION_ID);

    expect(keys).toContainEqual(['requests', ORGANIZATION_ID, 'activity', REQUEST_ID]);
    expect(keys).toContainEqual(['sla']);
  });

  it('invalidates exactly the keys an event affects', async () => {
    const { socket, queryClient, calls } = renderBell({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    const detail = ['requests', ORGANIZATION_ID, 'detail', REQUEST_ID];
    const comments = ['requests', ORGANIZATION_ID, 'comments', REQUEST_ID];
    const workOrders = ['work-orders'];
    queryClient.setQueryData(detail, { request: { id: REQUEST_ID } });
    queryClient.setQueryData(comments, { data: [] });
    queryClient.setQueryData(workOrders, { data: [] });

    fire(socket, 'request.updated', {
      tenantId: ORGANIZATION_ID,
      requestId: REQUEST_ID,
      requesterMemberId: 'm-1',
      status: 'in_progress',
    });

    await waitFor(() => {
      expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(true);
    });

    // A status change says nothing about comments or the technician's queue, and a
    // refetch there would be a request nobody asked for.
    expect(queryClient.getQueryState(comments)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(workOrders)?.isInvalidated).toBe(false);
  });

  it('refetches the inbox and the count when a notification arrives', async () => {
    const { socket, queryClient, calls } = renderBell({
      unread: 1,
      rows: [notification()],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    const list = ['notifications', ORGANIZATION_ID, 'list', { limit: 8 }];
    const count = ['notifications', ORGANIZATION_ID, 'unread-count'];
    queryClient.setQueryData(list, { data: [], nextCursor: null });
    queryClient.setQueryData(count, { count: 1 });

    fire(socket, 'notification.created', {
      tenantId: ORGANIZATION_ID,
      recipientMemberId: 'm-1',
      notificationId: 'n-new',
      notificationType: 'request_comment',
    });

    // The event carries no body, so nothing is patched: the inbox and the badge
    // are re-read over REST, which is where visibility is enforced.
    await waitFor(() => {
      expect(queryClient.getQueryState(list)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(count)?.isInvalidated).toBe(true);
    });
  });

  it('ignores an event that names another tenant', async () => {
    const { socket, queryClient, calls } = renderBell({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    const detail = ['requests', ORGANIZATION_ID, 'detail', REQUEST_ID];
    const inbox = ['notifications', ORGANIZATION_ID];
    queryClient.setQueryData(detail, { request: { id: REQUEST_ID } });
    queryClient.setQueryData(inbox, { data: [] });

    fire(socket, 'notification.created', {
      tenantId: OTHER_ORGANIZATION_ID,
      recipientMemberId: 'm-1',
      notificationId: 'n-1',
      notificationType: 'request_comment',
    });

    // Nothing was invalidated for this tenant: the filter dropped the event before
    // the mapping ran, rather than the mapping happening to match nothing.
    expect(queryClient.getQueryState(inbox)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(detail)?.isInvalidated).toBe(false);
  });

  it('refetches after a reconnect and shows the new-updates dot', async () => {
    const { socket, queryClient, calls } = renderBell({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    // First connect: generation 0, nothing to catch up on.
    expect(screen.queryByTestId('realtime-new-updates')).not.toBeInTheDocument();

    const inbox = ['notifications', ORGANIZATION_ID];
    const requests = ['requests', ORGANIZATION_ID];
    queryClient.setQueryData(inbox, { data: [] });
    queryClient.setQueryData(requests, { data: [] });

    // A drop and a recovery. Events published in the gap were never delivered and
    // are not replayed (edge Q77), so everything realtime-backed is now suspect.
    fire(socket, 'disconnect');
    fire(socket, 'connect');

    await waitFor(() => {
      expect(queryClient.getQueryState(inbox)?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(requests)?.isInvalidated).toBe(true);
    expect(await screen.findByTestId('realtime-new-updates')).toBeInTheDocument();

    // Opening the panel is what clears it.
    await userEvent.setup().click(screen.getByTestId('notification-bell'));
    await waitFor(() => {
      expect(screen.queryByTestId('realtime-new-updates')).not.toBeInTheDocument();
    });
  });
});

describe('notification preferences', () => {
  const preferences = [
    { type: 'request_status_changed', channel: 'in_app', enabled: true },
    { type: 'request_status_changed', channel: 'email', enabled: true },
  ];

  it('saves the whole matrix, not only the cell that changed', async () => {
    const server: Server = {
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences,
    };
    mockApi(server);

    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <MemoryRouter initialEntries={['/app/settings/notifications']}>
            <NotificationPreferencesPage />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );

    const user = userEvent.setup();
    const email = await screen.findByLabelText('Request status changed by Email');
    await user.click(email);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(server.patchBody).not.toBeNull();
    });

    const saved = (
      server.patchBody as {
        preferences: Array<{ type: string; channel: string; enabled: boolean }>;
      }
    ).preferences;

    // Every event type × two channels: the endpoint takes decisions as a set, so a
    // screen that sent one row would silently re-enable everything else. The count
    // follows `NOTIFICATION_TYPES` — nine types since P10-T5 added
    // `preventive_blocked`.
    expect(saved).toHaveLength(18);
    expect(saved).toEqual(
      expect.arrayContaining([
        { type: 'request_status_changed', channel: 'email', enabled: false },
        { type: 'request_status_changed', channel: 'in_app', enabled: true },
      ]),
    );
  });
});

describe('notification panel edge cases', () => {
  it('caps the panel at the newest eight and shows 99+ for a large count', async () => {
    const rows = Array.from({ length: 12 }, (_, index) =>
      notification({
        type: 'request_status_changed',
        payload: { requestId: REQUEST_ID },
        id: `n-${index}`,
      }),
    );
    const { socket, calls } = renderBell({
      unread: 250,
      rows,
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    expect(await screen.findByTestId('unread-badge')).toHaveTextContent('99+');

    await userEvent.setup().click(screen.getByTestId('notification-bell'));

    await waitFor(() => {
      expect(screen.getAllByTestId('notification-item')).toHaveLength(8);
    });
    // The panel asks the endpoint for eight, rather than fetching everything and
    // hiding the overflow on the client.
    expect(calls.some((call) => call.includes('/notifications?') && call.includes('limit=8'))).toBe(
      true,
    );
  });

  it('closes on Escape and on a pointerdown outside the panel', async () => {
    const { socket, calls } = renderBell({
      unread: 1,
      rows: [notification({ type: 'request_comment', payload: { requestId: REQUEST_ID } })],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    const user = userEvent.setup();
    await user.click(await screen.findByTestId('notification-bell'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByTestId('notification-bell'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    // A click anywhere outside the disclosure closes it; the header contains the
    // bell, so the body is the honest "outside".
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the offline notice when the socket drops while the panel is open', async () => {
    const { socket, calls } = renderBell({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    fire(socket, 'connect');
    await waitForTenant(calls);

    const user = userEvent.setup();
    await user.click(await screen.findByTestId('notification-bell'));
    expect(screen.queryByText(/live updates are paused/i)).not.toBeInTheDocument();

    fire(socket, 'disconnect');

    expect(await screen.findByText(/live updates are paused/i)).toBeInTheDocument();
  });
});

describe('notifications page', () => {
  function renderPage(server: Server, route = '/app/notifications') {
    const calls = mockApi(server);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    const rendered = render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[route]}>
            {route.includes('/settings/notifications') ? (
              <NotificationPreferencesPage />
            ) : (
              <NotificationsPage />
            )}
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );

    return { calls, queryClient, ...rendered };
  }

  it('loads the full inbox and filters to unread rows on request', async () => {
    const server: Server = {
      unread: 2,
      rows: [
        notification({ id: 'n-1', type: 'request_status_changed' }),
        notification({ id: 'n-2', type: 'sla_breached', payload: {} }),
        notification({ id: 'n-3', type: 'request_comment', readAt: '2026-11-30T09:00:00.000Z' }),
      ],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    };

    const { calls } = renderPage(server);

    await waitFor(() => expect(screen.getAllByTestId('notification-item')).toHaveLength(3));
    expect(
      calls.some((call) => call.includes('/notifications?') && call.includes('limit=20')),
    ).toBe(true);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Unread' }));

    await waitFor(() => expect(screen.getAllByTestId('notification-item')).toHaveLength(2));
    expect(calls.some((call) => call.includes('unread=true'))).toBe(true);
  });

  it('renders the empty and error states as distinct answers', async () => {
    const empty = renderPage({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
    });

    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();
    empty.unmount();

    renderPage({
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [],
      listFails: true,
    });

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('No notifications yet')).not.toBeInTheDocument();
  });

  it('keeps a saved preference after the page is reloaded', async () => {
    const server: Server = {
      unread: 0,
      rows: [],
      readAllCalls: 0,
      patchBody: null,
      preferences: [
        { type: 'request_status_changed', channel: 'in_app', enabled: true },
        { type: 'request_status_changed', channel: 'email', enabled: true },
      ],
    };

    const first = renderPage(server, '/app/settings/notifications');
    const user = userEvent.setup();

    const email = await screen.findByLabelText('Request status changed by Email');
    await user.click(email);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.patchBody).not.toBeNull());
    first.unmount();

    // A fresh client and a fresh mount: the only thing that can make the checkbox
    // still unchecked is the server's stored matrix.
    renderPage(server, '/app/settings/notifications');

    await waitFor(() => {
      expect(screen.getByLabelText('Request status changed by Email')).not.toBeChecked();
    });
  });
});
