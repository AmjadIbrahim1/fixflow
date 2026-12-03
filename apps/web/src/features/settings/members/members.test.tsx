import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import MembersPage from './members-page';

import type { InvitationRow, MemberRow, RoleOption } from './members-api';

import { resources } from '@/i18n';

/**
 * The roster (P10-T2), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module, and the stub keeps the rows, so
 * an invalidation that never happens shows up as a list that did not change. The
 * assertions are about what an administrator can *do*: invite with a role,
 * approve a waiting request, replace someone's roles, and remove a member.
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

const ROLE_OPTIONS: RoleOption[] = [
  { id: 'role-admin', name: 'Org Admin', systemKey: 'org_admin', isDisabled: false },
  { id: 'role-tech', name: 'Technician', systemKey: 'technician', isDisabled: false },
  { id: 'role-resident', name: 'Resident', systemKey: 'resident', isDisabled: false },
];

function member(overrides: Partial<MemberRow> = {}): MemberRow {
  return {
    membershipId: 'm-1',
    userId: 'u-1',
    name: 'Mona Hassan',
    email: 'mona@example.test',
    status: 'active',
    joinedAt: '2026-12-01T09:00:00.000Z',
    roles: [{ id: 'role-resident', name: 'Resident', systemKey: 'resident' }],
    ...overrides,
  };
}

function invitation(overrides: Partial<InvitationRow> = {}): InvitationRow {
  return {
    id: 'inv-1',
    email: 'new@example.test',
    role: { id: 'role-resident', name: 'Resident', systemKey: 'resident' },
    expiresAt: '2026-12-09T09:00:00.000Z',
    createdAt: '2026-12-02T09:00:00.000Z',
    ...overrides,
  };
}

interface Server {
  members: MemberRow[];
  invitations: InvitationRow[];
  calls: string[];
  /** Request bodies, so a test can assert what was sent. */
  bodies: unknown[];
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

    if (url.includes('/roles/options')) return json(200, { data: ROLE_OPTIONS });

    if (url.includes('/invitations')) {
      if (method === 'GET') return json(200, { data: server.invitations });
      const created = invitation({ id: 'inv-2' });
      server.invitations = [...server.invitations, created];
      return json(201, { invitation: created });
    }

    if (url.includes('/members')) {
      if (method === 'GET') return json(200, { members: server.members });

      if (method === 'DELETE') {
        const id = url.split('/members/')[1] ?? '';
        server.members = server.members.map((row) =>
          row.membershipId === id ? { ...row, status: 'suspended' as const } : row,
        );
        return new Response(null, { status: 204 });
      }

      if (url.endsWith('/approve')) {
        const id = url.split('/members/')[1]?.split('/')[0] ?? '';
        server.members = server.members.map((row) =>
          row.membershipId === id ? { ...row, status: 'active' as const } : row,
        );
        return json(200, { status: 'active' });
      }

      if (url.endsWith('/roles')) {
        const id = url.split('/members/')[1]?.split('/')[0] ?? '';
        const body = JSON.parse(String(init?.body ?? '{}')) as { roleIds?: string[] };
        const held = ROLE_OPTIONS.filter((role) => body.roleIds?.includes(role.id)).map((role) => ({
          id: role.id,
          name: role.name,
          systemKey: role.systemKey,
        }));
        server.members = server.members.map((row) =>
          row.membershipId === id ? { ...row, roles: held } : row,
        );
        return json(200, { roles: held });
      }

      return json(200, { status: 'active' });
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
        <MemoryRouter initialEntries={['/app/settings/members']}>
          <MembersPage />
          <Toaster />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/** The roster row for a member, found by name. */
function rowFor(name: string): HTMLElement {
  const row = screen
    .getAllByRole('listitem')
    .find((candidate) => within(candidate).queryByText(name));
  if (row === undefined) throw new Error(`no row for ${name}`);
  return row;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('roster', () => {
  it('shows a member with their roles and a removed one as a former member', async () => {
    mockServer({
      members: [
        member(),
        member({
          membershipId: 'm-2',
          userId: 'u-2',
          name: 'Omar Fathy',
          email: 'omar@example.test',
          status: 'suspended',
          roles: [],
        }),
      ],
      invitations: [],
      calls: [],
      bodies: [],
    });

    renderPage();

    await screen.findByText('Mona Hassan');
    const active = rowFor('Mona Hassan');
    expect(within(active).getByText('Active')).toBeInTheDocument();
    expect(within(active).getByText('Resident')).toBeInTheDocument();

    // Suspended is not "pending": the row is a former member, and the action is
    // reactivation rather than suspension.
    const former = rowFor('Omar Fathy');
    expect(within(former).getByText('Former member')).toBeInTheDocument();
    expect(within(former).getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
    expect(within(former).queryByRole('button', { name: 'Suspend' })).not.toBeInTheDocument();
    expect(within(former).getByText('No roles')).toBeInTheDocument();
  });

  it('invites an address with the role an administrator chose', async () => {
    const server: Server = { members: [], invitations: [], calls: [], bodies: [] };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Invite' }));
    await user.type(screen.getByLabelText('Email address'), 'tech@example.test');
    await user.selectOptions(screen.getByLabelText('Role'), 'role-tech');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(
      server.calls.some(
        (call) =>
          call.startsWith('POST') && call.includes(`/organizations/${ORGANIZATION_ID}/invitations`),
      ),
    ).toBe(true);
    expect(server.bodies).toContainEqual({ email: 'tech@example.test', roleId: 'role-tech' });
  });

  it('approves a waiting request with a chosen role', async () => {
    const server: Server = {
      members: [
        member({ membershipId: 'm-pending', name: 'Sara Ali', status: 'pending', roles: [] }),
      ],
      invitations: [],
      calls: [],
      bodies: [],
    };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    // Pending requests are their own section, above the roster. Wait for the
    // applicant's name, not the heading: the heading renders before the query
    // resolves, and the buttons appear with the row.
    await screen.findByText('Sara Ali');
    expect(screen.getByText('Join requests')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await user.selectOptions(screen.getByLabelText('Role'), 'role-tech');
    // Two "Approve" buttons exist now (the row and the dialog): the dialog's is
    // the one that decides.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve' }));

    expect(server.calls.some((call) => call.includes('/members/m-pending/approve'))).toBe(true);
    expect(server.bodies).toContainEqual({ roleId: 'role-tech' });
  });

  it('replaces the roles a member holds', async () => {
    const server: Server = { members: [member()], invitations: [], calls: [], bodies: [] };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit roles' }));
    // The checkbox starts ticked because they hold Resident; add Technician.
    await user.click(screen.getByRole('checkbox', { name: 'Technician' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(server.calls.some((call) => call.startsWith('PUT'))).toBe(true);
    expect(server.bodies).toContainEqual({ roleIds: ['role-resident', 'role-tech'] });
  });

  it('removes a member only after a confirmation', async () => {
    const server: Server = { members: [member()], invitations: [], calls: [], bodies: [] };
    mockServer(server);

    renderPage();
    const user = userEvent.setup();

    await screen.findByText('Mona Hassan');
    await user.click(within(rowFor('Mona Hassan')).getByRole('button', { name: 'Remove' }));

    // Nothing is sent until the confirmation dialog is accepted.
    expect(server.calls.some((call) => call.startsWith('DELETE'))).toBe(false);

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));

    expect(server.calls.some((call) => call.startsWith('DELETE'))).toBe(true);
    expect(await screen.findByText('Former member')).toBeInTheDocument();
  });
});
