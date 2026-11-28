import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestBoard } from './request-board';

import { resources } from '@/i18n';

/**
 * The Kanban board (P6-T6).
 *
 * `fetch` is stubbed, and the stub *is* a tiny server: a move mutates the rows it
 * will return next, so a refetch after the optimistic update agrees with what the
 * board already drew. Without that, an optimistic test can pass while the real
 * screen flickers back to the old column.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';

type Row = {
  id: string;
  code: string;
  title: string;
  status: string;
  priority: string;
  version: number;
  createdAt: string;
};

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    code: 'REQ-000001',
    title: 'Leaking pipe',
    status: 'pending',
    priority: 'high',
    version: 1,
    createdAt: '2026-11-27T09:00:00.000Z',
    ...overrides,
  };
}

interface Server {
  rows: Row[];
  /** When set, a status move answers with this error instead of applying. */
  refusal?: { status: number; code: string };
  /**
   * Leaves every GET after the first one unresolved.
   *
   * That is how the rollback assertion is made honest: with a refetch that can
   * still answer, a refused move would return to its column even if the rollback
   * were missing — the test would pass for the wrong reason.
   */
  holdRefetch?: boolean;
  moves: Array<{ url: string; body: unknown }>;
}

function mockServer(server: Server): void {
  let getCount = 0;

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;

    if (url.includes('/status') && method === 'POST') {
      server.moves.push({ url, body });

      if (server.refusal !== undefined) {
        return new Response(
          JSON.stringify({
            error: { code: server.refusal.code, message: 'refused', requestId: 'req-1' },
          }),
          { status: server.refusal.status, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const target = (body as { status: string }).status;
      const requestId = url.split('/maintenance-requests/')[1]?.split('/')[0];
      server.rows = server.rows.map((entry) =>
        entry.id === requestId ? { ...entry, status: target, version: entry.version + 1 } : entry,
      );

      return new Response(JSON.stringify({ request: server.rows[0], related: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('/maintenance-requests') && method === 'GET') {
      getCount += 1;
      if (server.holdRefetch === true && getCount > 1) {
        return new Promise<Response>(() => {});
      }

      return new Response(JSON.stringify({ data: server.rows, nextCursor: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`unexpected request: ${method} ${url}`);
  });
}

function renderBoard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <RequestBoard organizationId={ORGANIZATION_ID} query={{}} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('request board', () => {
  it('moves a card into the chosen column and keeps the counts honest', async () => {
    const server: Server = {
      rows: [row({ id: 'wo-1', code: 'REQ-000001' })],
      moves: [],
    };
    mockServer(server);

    const user = userEvent.setup();
    renderBoard();

    const pendingColumn = await screen.findByTestId('column-pending');
    expect(within(pendingColumn).getByText('Leaking pipe')).toBeInTheDocument();
    expect(screen.getByTestId('count-pending')).toHaveTextContent('1');

    // The keyboard path: a select on the card, not a drag.
    await user.selectOptions(
      screen.getByLabelText('Move REQ-000001 to another status'),
      'assigned',
    );

    await waitFor(() => {
      expect(
        within(screen.getByTestId('column-assigned')).getByText('Leaking pipe'),
      ).toBeInTheDocument();
    });
    expect(within(screen.getByTestId('column-pending')).queryByText('Leaking pipe')).toBeNull();
    expect(screen.getByTestId('count-assigned')).toHaveTextContent('1');
    expect(screen.getByTestId('count-pending')).toHaveTextContent('0');

    // The version travelled with the move, which is what makes two dispatchers safe.
    expect(server.moves[0]?.body).toEqual({ status: 'assigned', version: 1 });
  });

  it('puts a refused move back where it was and says why', async () => {
    const server: Server = {
      rows: [row({ id: 'wo-1', code: 'REQ-000001', status: 'resolved' })],
      refusal: { status: 409, code: 'ILLEGAL_TRANSITION' },
      holdRefetch: true,
      moves: [],
    };
    mockServer(server);

    const user = userEvent.setup();
    renderBoard();

    await user.selectOptions(
      await screen.findByLabelText('Move REQ-000001 to another status'),
      'assigned',
    );

    // The card returns to its column rather than sitting in a state the server
    // never agreed to.
    await waitFor(() => {
      expect(
        within(screen.getByTestId('column-resolved')).getByText('Leaking pipe'),
      ).toBeInTheDocument();
    });
    expect(within(screen.getByTestId('column-assigned')).queryByText('Leaking pipe')).toBeNull();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That move is not allowed from this status.',
    );
    expect(server.moves).toHaveLength(1);
  });

  it('renders a drag handle and a row count for every column', async () => {
    const server: Server = {
      rows: [
        row({ id: 'wo-1', code: 'REQ-000001' }),
        row({ id: 'wo-2', code: 'REQ-000002', status: 'in_progress' }),
      ],
      moves: [],
    };
    mockServer(server);

    renderBoard();

    const handle = await screen.findByRole('button', { name: 'Drag REQ-000001' });
    expect(handle).toHaveAttribute('aria-roledescription', 'draggable');

    expect(screen.getByTestId('count-pending')).toHaveTextContent('1');
    expect(screen.getByTestId('count-in_progress')).toHaveTextContent('1');
    expect(screen.getByTestId('count-closed')).toHaveTextContent('0');
  });
});
