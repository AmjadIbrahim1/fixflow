import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PreventivePage from './preventive-page';

import type { PreventiveScheduleRow } from './preventive-api';

import { resources } from '@/i18n';

/**
 * The preventive screen (P10-T5), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module, and the stub keeps the rows, so
 * an invalidation that never happens shows up as a list that did not change. Three
 * things are asserted, and the first is why the screen exists: the row says when it
 * next fires, and says it in words when the answer is "waiting for the job to
 * finish" rather than a blank.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

const ORGANIZATION_ID = '01a21d2a-1d58-723f-9edc-5dba74a3905e';
const PROPERTY_ID = '01a21d2a-1d58-723f-9edc-5dba74a39070';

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

function schedule(overrides: Partial<PreventiveScheduleRow> = {}): PreventiveScheduleRow {
  return {
    id: '01a21d2a-1d58-723f-9edc-5dba74a39080',
    title: 'Quarterly riser service',
    description: 'Service the riser and check every valve.',
    propertyId: PROPERTY_ID,
    propertyName: 'Nile Tower',
    unitId: null,
    unitLabel: null,
    assetId: null,
    categoryId: null,
    categoryNameAr: null,
    categoryNameEn: null,
    mode: 'fixed_interval',
    intervalDays: 90,
    nextRunAt: '2026-12-30T09:00:00.000Z',
    lastRunAt: null,
    isActive: true,
    version: 1,
    createdByMemberId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
    createdByName: 'Ops Admin',
    lastRun: null,
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    ...overrides,
  };
}

interface Server {
  schedules: PreventiveScheduleRow[];
  calls: string[];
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
    if (url.includes('/categories')) return json(200, { data: [] });
    if (url.includes('/properties')) {
      return json(200, {
        data: [{ id: PROPERTY_ID, name: 'Nile Tower', code: 'NT-1' }],
        nextCursor: null,
      });
    }

    if (url.includes('/preventive-schedules')) {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const created = schedule({
          id: '01a21d2a-1d58-723f-9edc-5dba74a39099',
          title: String(body['title'] ?? 'New service'),
          mode: body['mode'] === 'from_completion' ? 'from_completion' : 'fixed_interval',
          intervalDays: Number(body['intervalDays'] ?? 30),
          nextRunAt: null,
        });
        server.schedules = [...server.schedules, created];
        return json(201, { schedule: created });
      }

      if (method === 'PATCH') {
        const id = url.split('/preventive-schedules/')[1] ?? '';
        const existing = server.schedules.find((row) => row.id === id);
        if (existing === undefined) return json(404, { error: { code: 'NOT_FOUND' } });
        const body = JSON.parse(String(init?.body ?? '{}')) as { isActive?: boolean };
        const updated = {
          ...existing,
          isActive: body.isActive ?? existing.isActive,
          version: existing.version + 1,
        };
        server.schedules = server.schedules.map((row) => (row.id === id ? updated : row));
        return json(200, { schedule: updated });
      }

      return json(200, { data: server.schedules });
    }

    return json(404, { error: { code: 'NOT_FOUND' } });
  });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/preventive']}>
          <PreventivePage />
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

describe('preventive screen', () => {
  it('shows the cadence and when the schedule next fires', async () => {
    mockServer({ schedules: [schedule()], calls: [] });
    renderPage();

    expect(await screen.findByText('Quarterly riser service')).toBeInTheDocument();
    expect(screen.getByText('Every 90 days')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/Nile Tower/)).toBeInTheDocument();
    expect(screen.getByText(/Next due 2026-12-30T09:00:00.000Z/)).toBeInTheDocument();
    expect(screen.getByText(/Not run yet/)).toBeInTheDocument();
  });

  it('says a from_completion schedule is waiting, instead of leaving the cell blank', async () => {
    mockServer({
      schedules: [
        schedule({
          mode: 'from_completion',
          intervalDays: 30,
          nextRunAt: null,
          lastRun: {
            requestId: '01a21d2a-1d58-723f-9edc-5dba74a39100',
            requestCode: 'REQ-000004',
            requestStatus: 'resolved',
            workOrderStatus: 'completed',
            cycleDueAt: '2026-12-01T09:00:00.000Z',
          },
        }),
      ],
      calls: [],
    });
    renderPage();

    expect(await screen.findByText(/Waiting for the generated job to finish/)).toBeInTheDocument();
    expect(screen.getByText(/30 days after completion/)).toBeInTheDocument();
    expect(screen.getByText(/Last: REQ-000004/)).toBeInTheDocument();
  });

  it('creates a schedule through the dialog', async () => {
    const server: Server = { schedules: [], calls: [] };
    mockServer(server);
    renderPage();

    expect(
      await screen.findByText('No schedules yet. Add the first recurring service.'),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Add schedule' }));
    await userEvent.type(screen.getByLabelText(/Service name/), 'Lift inspection');
    await userEvent.type(screen.getByLabelText(/What is done/), 'Inspect the lift and log it.');
    await userEvent.selectOptions(screen.getByLabelText(/Property/), PROPERTY_ID);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Lift inspection')).toBeInTheDocument();
    expect(
      server.calls.some(
        (call) => call === `POST /api/v1/organizations/${ORGANIZATION_ID}/preventive-schedules`,
      ),
    ).toBe(true);
  });

  it('pauses a schedule so it stops generating work', async () => {
    const server: Server = { schedules: [schedule()], calls: [] };
    mockServer(server);
    renderPage();

    await screen.findByText('Quarterly riser service');
    const row = rowFor('Quarterly riser service');
    await userEvent.click(within(row).getByRole('button', { name: 'Pause' }));

    expect(await screen.findByText('Paused')).toBeInTheDocument();
    expect(
      server.calls.some(
        (call) =>
          call ===
          `PATCH /api/v1/organizations/${ORGANIZATION_ID}/preventive-schedules/${schedule().id}`,
      ),
    ).toBe(true);
  });
});
