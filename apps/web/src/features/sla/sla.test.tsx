import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SlaOverduePage from './overdue-page';
import SlaPoliciesPage from './policies-page';
import { formatRemaining, SlaBadge } from './sla-badge';

import type { SlaBadge as SlaBadgeData, SlaPolicy } from './sla-api';

import { resources } from '@/i18n';

/**
 * The SLA surfaces (P7-T5), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module, and the stub keeps its own rows, so
 * an invalidation that never happens shows up as a list that did not change.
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

/** A policy row, with the fields the page reads. */
function policy(overrides: Partial<SlaPolicy> = {}): SlaPolicy {
  return {
    id: '01a21d2a-1d58-723f-9edc-5dba74a39080',
    name: 'Standard',
    version: 1,
    isActive: true,
    categoryId: null,
    responseMinutes: 60,
    resolutionMinutes: 240,
    pauseStatuses: ['waiting_parts'],
    criticalMultiplier: 0.5,
    highMultiplier: 0.75,
    createdFromId: null,
    createdAt: '2026-11-27T09:00:00.000Z',
    ...overrides,
  };
}

/** A badge, two hours from its deadline by default. */
function badge(overrides: Partial<SlaBadgeData> = {}): SlaBadgeData {
  const due = new Date(Date.now() + 2 * 3_600_000).toISOString();
  return {
    state: 'on_track',
    policyVersion: 1,
    responseDueAt: new Date(Date.now() + 3_600_000).toISOString(),
    responseMetAt: null,
    resolutionDueAt: due,
    completedAt: null,
    pausedAt: null,
    pausedTotalSeconds: 0,
    breachedAt: null,
    escalationLevel: 0,
    responseMissed: false,
    ...overrides,
  };
}

interface Server {
  policies: SlaPolicy[];
  overdue: Array<Record<string, unknown>>;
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

    if (url.includes('/sla/overdue')) return json(200, { data: server.overdue });

    if (url.includes('/sla/policies')) {
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

        // A version route answers with version + 1 and deactivates the previous row,
        // which is what the page's invalidation must then re-read.
        if (url.includes('/versions')) {
          const policyId = url.split('/sla/policies/')[1]?.split('/')[0] ?? '';
          const previous = server.policies.find((row) => row.id === policyId);
          if (previous === undefined) return json(404, { error: { code: 'NOT_FOUND' } });

          server.policies = server.policies.map((row) =>
            row.id === policyId ? { ...row, isActive: false } : row,
          );
          const next = policy({
            ...previous,
            id: '01a21d2a-1d58-723f-9edc-5dba74a39081',
            version: previous.version + 1,
            isActive: true,
            createdFromId: previous.id,
            responseMinutes: Number(body['responseMinutes'] ?? previous.responseMinutes),
            resolutionMinutes: Number(body['resolutionMinutes'] ?? previous.resolutionMinutes),
          });
          server.policies = [next, ...server.policies];
          return json(201, { policy: next });
        }

        const created = policy({
          name: String(body['name']),
          responseMinutes: Number(body['responseMinutes']),
          resolutionMinutes: Number(body['resolutionMinutes']),
        });
        server.policies = [created, ...server.policies];
        return json(201, { policy: created });
      }

      return json(200, { data: server.policies });
    }

    return json(404, { error: { code: 'NOT_FOUND' } });
  });
}

function renderPage(node: React.ReactElement, path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('SlaBadge', () => {
  const states = [
    ['on_track', 'On track'],
    ['at_risk', 'At risk'],
    ['breached', 'Breached'],
    ['completed', 'Completed'],
    ['met', 'Met'],
  ] as const;

  it('renders every state as a word, not only a colour', () => {
    for (const [state, label] of states) {
      const { unmount } = render(
        <I18nextProvider i18n={i18n}>
          <SlaBadge badge={badge({ state })} />
        </I18nextProvider>,
      );
      expect(screen.getByText(label)).toBeInTheDocument();
      unmount();
    }
  });

  it('renders nothing at all when the tenant has no policy', () => {
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SlaBadge badge={null} />
      </I18nextProvider>,
    );

    // A neutral badge here would imply tracking that does not exist.
    expect(container).toBeEmptyDOMElement();
  });

  it('says a paused clock is paused instead of showing a frozen countdown', () => {
    const now = new Date('2026-03-01T12:00:00.000Z');
    vi.useFakeTimers();
    vi.setSystemTime(now);

    render(
      <I18nextProvider i18n={i18n}>
        <SlaBadge
          badge={badge({
            // The pause began two hours ago and has not been resumed: `pausedTotal`
            // only counts *finished* pauses, so the running one must be added.
            pausedAt: new Date(now.getTime() - 2 * 3_600_000).toISOString(),
            pausedTotalSeconds: 0,
          })}
        />
      </I18nextProvider>,
    );

    expect(screen.getByText(/paused 2h/)).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('shows no countdown once the work is finished', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <SlaBadge badge={badge({ state: 'completed', completedAt: new Date().toISOString() })} />
      </I18nextProvider>,
    );

    // A countdown beside "Completed" is arithmetic about a race already over.
    expect(screen.queryByText(/\dh/)).not.toBeInTheDocument();
  });

  it('formats remaining time in coarse units, with a minus sign when overdue', () => {
    const now = new Date('2026-03-01T12:00:00.000Z');
    const due = (offsetMs: number) => new Date(now.getTime() + offsetMs).toISOString();

    expect(formatRemaining(due(3 * 86_400_000), now)).toBe('3d');
    expect(formatRemaining(due(2 * 3_600_000), now)).toBe('2h');
    expect(formatRemaining(due(30 * 60_000), now)).toBe('30m');
    expect(formatRemaining(due(30_000), now)).toBe('under 1m');
    expect(formatRemaining(due(-3_600_000), now)).toBe('-1h');
  });
});

describe('overdue queue', () => {
  it('lists overdue requests with their badge and hides the empty state', async () => {
    mockServer({
      policies: [],
      overdue: [
        {
          requestId: 'r1',
          requestCode: 'REQ-000007',
          requestTitle: 'Leaking boiler',
          requestStatus: 'in_progress',
          requestPriority: 'high',
          sla: badge({ state: 'breached', breachedAt: new Date().toISOString() }),
        },
      ],
      calls: [],
    });

    renderPage(<SlaOverduePage />, '/app/sla');

    expect(await screen.findByText('REQ-000007')).toBeInTheDocument();
    expect(screen.getByText('Leaking boiler')).toBeInTheDocument();
    const row = screen
      .getAllByRole('row')
      .find((candidate) => within(candidate).queryByText('REQ-000007'));
    expect(row).toBeDefined();
    expect(within(row as HTMLElement).getByText('Breached')).toBeInTheDocument();
    expect(screen.queryByText('Nothing is overdue')).not.toBeInTheDocument();
  });

  it('says nothing is overdue rather than showing an empty table', async () => {
    mockServer({ policies: [], overdue: [], calls: [] });

    renderPage(<SlaOverduePage />, '/app/sla');

    expect(await screen.findByText('Nothing is overdue')).toBeInTheDocument();
    expect(screen.getByText('Every open request is still inside its target.')).toBeInTheDocument();
  });
});

describe('policy settings', () => {
  it('lists every version and marks the superseded one', async () => {
    mockServer({
      policies: [
        policy({ id: 'v2', version: 2, isActive: true, createdFromId: 'v1' }),
        policy({ id: 'v1', version: 1, isActive: false, resolutionMinutes: 480 }),
      ],
      overdue: [],
      calls: [],
    });

    renderPage(<SlaPoliciesPage />, '/app/sla/policies');

    // Both versions carry the same chain name, which is the point: a rename would be
    // a new chain with no history behind it.
    expect((await screen.findAllByText('Standard')).length).toBe(2);
    expect(screen.getByText('Active')).toBeInTheDocument();
    // The superseded version stays listed: it is the record of what the target used
    // to be, which is how a past breach stays explainable.
    expect(screen.getByText('Superseded')).toBeInTheDocument();
    expect(screen.getByText(/Version 1/)).toBeInTheDocument();
    expect(screen.getByText(/Version 2/)).toBeInTheDocument();
  });

  it('saves an edit as a new version and shows it as active', async () => {
    const server: Server = {
      policies: [policy({ id: 'v1', version: 1 })],
      overdue: [],
      calls: [],
    };
    mockServer(server);

    renderPage(<SlaPoliciesPage />, '/app/sla/policies');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Save as new version' }));

    // The note says what the edit does before it is made.
    expect(
      screen.getByText(/Editing creates version 2 and deactivates version 1/),
    ).toBeInTheDocument();

    const resolution = screen.getByLabelText(/Resolution target/);
    await user.clear(resolution);
    await user.type(resolution, '120');
    await user.click(screen.getByRole('button', { name: 'Save as new version' }));

    // The version route was called, not a PATCH on the existing row.
    expect(server.calls.some((call) => call.includes('/sla/policies/v1/versions'))).toBe(true);
    expect(await screen.findByText(/Version 2/)).toBeInTheDocument();
  });

  it('refuses a resolution target shorter than the response target, before sending it', async () => {
    const server: Server = { policies: [policy({ id: 'v1' })], overdue: [], calls: [] };
    mockServer(server);

    renderPage(<SlaPoliciesPage />, '/app/sla/policies');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Save as new version' }));

    const resolution = screen.getByLabelText(/Resolution target/);
    await user.clear(resolution);
    await user.type(resolution, '10');
    await user.click(screen.getByRole('button', { name: 'Save as new version' }));

    // The same rule the server enforces, said where the person can fix it.
    expect(
      await screen.findByText('The resolution target cannot be shorter than the response target.'),
    ).toBeInTheDocument();
    expect(server.calls.some((call) => call.includes('/versions'))).toBe(false);
  });
});
