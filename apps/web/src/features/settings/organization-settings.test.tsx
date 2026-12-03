import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import OrganizationSettingsPage from './organization-settings-page';

import type { OrganizationSettingsRow } from './settings-api';

import { resources } from '@/i18n';

/**
 * The organization settings screen (P10-T3), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module, so the assertions can be about
 * what an administrator can *do* — read the current configuration, save a change,
 * be stopped by an invalid cap, and delete the workspace only after a
 * confirmation that names the consequence.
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
    organization: { id: ORGANIZATION_ID, name: 'Al Nile Tower', slug: 'al-nile-tower' },
    roles: [
      { id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: 'Org Admin', systemKey: 'org_admin' },
    ],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
};

function settingsRow(overrides: Partial<OrganizationSettingsRow> = {}): OrganizationSettingsRow {
  return {
    id: ORGANIZATION_ID,
    name: 'Al Nile Tower',
    slug: 'al-nile-tower',
    timezone: 'Africa/Cairo',
    defaultLocale: 'ar',
    joinApprovalRequired: true,
    autoAssignWorkOrders: false,
    maxOpenWorkOrdersPerTechnician: 10,
    ...overrides,
  };
}

interface Server {
  row: OrganizationSettingsRow;
  /** PATCH bodies, so a test can assert what was sent. */
  bodies: unknown[];
  calls: string[];
  /** When set, the next save fails with this error envelope. */
  failWith?: { status: number; code: string };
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
    if (init?.body !== undefined) server.bodies.push(JSON.parse(String(init.body)));

    if (url.includes('/memberships/me')) return json(200, membership);

    if (url.endsWith('/settings')) {
      if (method === 'PATCH') {
        if (server.failWith !== undefined) {
          return json(server.failWith.status, {
            error: { code: server.failWith.code, message: 'refused', requestId: 'r-1' },
          });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as Partial<OrganizationSettingsRow>;
        server.row = { ...server.row, ...body };
        return json(200, server.row);
      }
      return json(200, server.row);
    }

    if (method === 'DELETE') {
      return json(200, {
        deletedAt: '2026-12-03T09:00:00.000Z',
        purgeAfter: '2027-01-02T09:00:00.000Z',
      });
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
        <MemoryRouter initialEntries={['/app/settings/organization']}>
          <Routes>
            <Route path="/app/settings/organization" element={<OrganizationSettingsPage />} />
            <Route path="/login" element={<p>sign-in-screen</p>} />
          </Routes>
          <Toaster />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('organization settings', () => {
  it('shows the configuration the API reports', async () => {
    mockServer({ row: settingsRow(), bodies: [], calls: [] });

    renderPage();

    expect(await screen.findByLabelText('Organization name')).toHaveValue('Al Nile Tower');
    expect(screen.getByLabelText('Handle (slug)')).toHaveValue('al-nile-tower');
    expect(screen.getByLabelText('Time zone')).toHaveValue('Africa/Cairo');
    expect(screen.getByLabelText('Default language')).toHaveValue('ar');
    expect(screen.getByLabelText('Open work orders per technician')).toHaveValue(10);
    expect(screen.getByLabelText('Assign automatically')).not.toBeChecked();
    // Approval is on by default: a building's roster is not self-service.
    expect(screen.getByLabelText('Join requests need approval')).toBeChecked();
  });

  it('saves the whole form, including the toggles', async () => {
    const server: Server = { row: settingsRow(), bodies: [], calls: [] };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    const name = await screen.findByLabelText('Organization name');
    await user.clear(name);
    await user.type(name, 'Nile Facilities');
    const cap = screen.getByLabelText('Open work orders per technician');
    await user.clear(cap);
    await user.type(cap, '4');
    await user.click(screen.getByLabelText('Assign automatically'));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(server.bodies).toContainEqual({
      name: 'Nile Facilities',
      slug: 'al-nile-tower',
      timezone: 'Africa/Cairo',
      defaultLocale: 'ar',
      joinApprovalRequired: true,
      autoAssignWorkOrders: true,
      maxOpenWorkOrdersPerTechnician: 4,
    });
  });

  it('refuses to save a cap outside the documented range', async () => {
    const server: Server = { row: settingsRow(), bodies: [], calls: [] };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    const cap = await screen.findByLabelText('Open work orders per technician');
    await user.clear(cap);
    await user.type(cap, '0');

    expect(screen.getByText('Enter a whole number between 1 and 50.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    // Nothing was sent: the form already knows the value is wrong.
    expect(server.bodies).toEqual([]);
  });

  it('deletes the organization only after a confirmation, and lands on sign-in', async () => {
    const server: Server = { row: settingsRow(), bodies: [], calls: [] };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Delete organization' }));

    // Nothing is sent until the dialog's own button is pressed.
    expect(server.calls.some((call) => call.startsWith('DELETE'))).toBe(false);

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete organization' }),
    );

    expect(server.calls.some((call) => call.startsWith('DELETE'))).toBe(true);
    // Every session is gone, so the screen hands over to the sign-in page.
    expect(await screen.findByText('sign-in-screen')).toBeInTheDocument();
  });

  it('explains a taken handle instead of showing a generic failure', async () => {
    const server: Server = {
      row: settingsRow(),
      bodies: [],
      calls: [],
      failWith: { status: 409, code: 'SLUG_TAKEN' },
    };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Save' }));

    expect(
      await screen.findByText(
        'That handle is taken, or belonged to another organization and is kept for its old links. Choose another.',
      ),
    ).toBeInTheDocument();
  });
});
