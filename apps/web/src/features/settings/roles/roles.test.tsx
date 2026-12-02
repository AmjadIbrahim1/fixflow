import { PERMISSIONS } from '@fixflow/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RolesPage from './roles-page';

import type { RoleRow } from './roles-api';

import { resources } from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';

/**
 * The role editor (P10-T1), against a stubbed network.
 *
 * `fetch` is stubbed rather than the api module, and the stub keeps the rows, so
 * an invalidation that never happens shows up as a list that did not change. The
 * assertions are about what an administrator can *do* here: duplicate instead of
 * edit a shipped role, save an explicit deny, and hear about a permission they
 * cannot hand out.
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

/** A role row, with the fields the page reads. */
function role(overrides: Partial<RoleRow> = {}): RoleRow {
  return {
    id: '01a21d2a-1d58-723f-9edc-5dba74a39080',
    name: 'Resident',
    description: 'Files requests for the unit they live in.',
    isSystem: true,
    systemKey: 'resident',
    isDisabled: false,
    memberCount: 4,
    grants: [
      { permission: 'request.create', effect: 'allow' },
      { permission: 'request.view_own', effect: 'allow' },
    ],
    updatedAt: '2026-12-01T09:00:00.000Z',
    ...overrides,
  };
}

interface Server {
  roles: RoleRow[];
  catalog: string[];
  calls: string[];
  /** The status the next write answers with, for the refusal case. */
  writeStatus?: number;
  writeCode?: string;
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

    if (url.includes('/roles')) {
      if (method !== 'GET') {
        if (server.writeStatus !== undefined) {
          return json(server.writeStatus, { error: { code: server.writeCode ?? 'FORBIDDEN' } });
        }

        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

        if (url.includes('/duplicate')) {
          const sourceId = url.split('/roles/')[1]?.split('/')[0] ?? '';
          const source = server.roles.find((row) => row.id === sourceId);
          if (source === undefined) return json(404, { error: { code: 'NOT_FOUND' } });
          const copy = role({
            id: '01a21d2a-1d58-723f-9edc-5dba74a39090',
            name: String(body['name'] ?? `${source.name} (copy)`),
            isSystem: false,
            systemKey: null,
            memberCount: 0,
            grants: source.grants,
          });
          server.roles = [...server.roles, copy];
          return json(201, { role: copy });
        }

        const targetId = url.split('/roles/')[1] ?? '';
        const target = server.roles.find((row) => row.id === targetId);
        if (target === undefined) return json(404, { error: { code: 'NOT_FOUND' } });

        const updated = role({
          ...target,
          ...(body['name'] === undefined ? {} : { name: String(body['name']) }),
          ...(body['description'] === undefined
            ? {}
            : { description: String(body['description']) }),
          ...(body['isDisabled'] === undefined ? {} : { isDisabled: Boolean(body['isDisabled']) }),
          ...(body['grants'] === undefined ? {} : { grants: body['grants'] as RoleRow['grants'] }),
        });
        server.roles = server.roles.map((row) => (row.id === updated.id ? updated : row));
        return json(200, { role: updated });
      }

      return json(200, { data: server.roles, catalog: server.catalog });
    }

    return json(404, { error: { code: 'NOT_FOUND' } });
  });
}

function renderPage(node: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/app/settings/roles']}>
          {node}
          {/* The app mounts one of these in `providers.tsx`; a test that asserts on
              an error message has to give the toast somewhere to render. */}
          <Toaster />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/** The list row for a role, found by its name. */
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

describe('permission copy', () => {
  it('names every permission and every group in both languages', () => {
    // Read from `PERMISSIONS`, not retyped: a capability added to the product is a
    // failing test here rather than a raw `request.something` in the matrix.
    const lookup = (locale: unknown, key: string): unknown =>
      key
        .split('.')
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          locale,
        );

    const missing: string[] = [];
    for (const permission of PERMISSIONS) {
      const group = `roles.group.${permission.split('.')[0]}`;
      for (const [label, locale] of [
        ['en', en],
        ['ar', ar],
      ] as const) {
        if (lookup(locale, `roles.permission.${permission}`) === undefined) {
          missing.push(`${label}:roles.permission.${permission}`);
        }
        if (lookup(locale, group) === undefined) missing.push(`${label}:${group}`);
      }
    }

    expect(missing).toEqual([]);
  });
});

describe('role list', () => {
  it('shows a shipped role as built-in and offers Duplicate instead of Edit', async () => {
    mockServer({
      roles: [role({ id: 'r-org', name: 'Org Admin', systemKey: 'org_admin', memberCount: 1 })],
      catalog: ['request.create'],
      calls: [],
    });

    renderPage(<RolesPage />);

    await screen.findByText('Org Admin');
    const row = rowFor('Org Admin');
    expect(within(row).getByText('Built-in')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Duplicate' })).toBeInTheDocument();
    // Editing a shipped role is not an offer the UI may make: the API answers 409.
    expect(within(row).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(row).getByText('1 member')).toBeInTheDocument();
  });

  it('duplicates a shipped role and lists the copy as an editable custom role', async () => {
    const server: Server = {
      roles: [role({ id: 'r-resident', name: 'Resident' })],
      catalog: ['request.create'],
      calls: [],
    };
    mockServer(server);

    renderPage(<RolesPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));

    // The dialog prefills a name, so an administrator who simply wants the copy can
    // confirm without inventing one.
    expect(screen.getByLabelText('Name')).toHaveValue('Resident (copy)');
    await user.click(screen.getByRole('button', { name: 'Create copy' }));

    expect(server.calls.some((call) => call.includes('/roles/r-resident/duplicate'))).toBe(true);

    // The copy is a tenant role, so it lists as Custom and is editable — which is
    // the entire reason duplicating exists (edgeCases Q22).
    const copyRow = await screen
      .findByText('Resident (copy)')
      .then(() => rowFor('Resident (copy)'));
    expect(within(copyRow).getByText('Custom')).toBeInTheDocument();
    expect(within(copyRow).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });
});

describe('permission matrix', () => {
  it('saves an explicit deny and omits a permission left unset', async () => {
    const server: Server = {
      roles: [
        role({
          id: 'r-custom',
          name: 'Night supervisor',
          isSystem: false,
          systemKey: null,
          grants: [
            { permission: 'request.create', effect: 'allow' },
            { permission: 'request.view_own', effect: 'allow' },
          ],
        }),
      ],
      catalog: ['request.create', 'request.view_own'],
      calls: [],
    };
    mockServer(server);

    renderPage(<RolesPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit' }));

    // Two positions, two meanings: "Deny" removes the permission from whoever holds
    // this role, and "Unset" says nothing about it — which is how a role composes
    // with the other roles a member holds.
    await user.selectOptions(screen.getByLabelText('Create a request'), 'deny');
    await user.selectOptions(screen.getByLabelText('See own requests'), 'inherit');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(server.calls.some((call) => call.startsWith('PATCH'))).toBe(true);
    expect(server.roles[0]?.grants).toEqual([{ permission: 'request.create', effect: 'deny' }]);
  });

  it('explains a permission the caller cannot grant instead of pretending it saved', async () => {
    const server: Server = {
      roles: [
        role({
          id: 'r-custom',
          name: 'Night supervisor',
          isSystem: false,
          systemKey: null,
          grants: [{ permission: 'request.create', effect: 'allow' }],
        }),
      ],
      catalog: ['request.create'],
      calls: [],
      writeStatus: 403,
      writeCode: 'PERMISSION_NOT_HELD',
    };
    mockServer(server);

    renderPage(<RolesPage />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.selectOptions(screen.getByLabelText('Create a request'), 'deny');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // The server's code is translated by the client; showing its Arabic prose in an
    // English interface is how a bilingual product leaks one language into another.
    expect(
      await screen.findByText('You cannot grant or deny a permission you do not hold.'),
    ).toBeInTheDocument();
  });

  it('shows a disabled role as inert and offers Enable', async () => {
    const server: Server = {
      roles: [
        role({
          id: 'r-sleepy',
          name: 'Old dispatchers',
          isSystem: false,
          systemKey: null,
          isDisabled: true,
          grants: [{ permission: 'request.assign', effect: 'allow' }],
        }),
      ],
      catalog: ['request.assign'],
      calls: [],
    };
    mockServer(server);

    renderPage(<RolesPage />);
    const user = userEvent.setup();

    await screen.findByText('Old dispatchers');
    const row = rowFor('Old dispatchers');
    expect(within(row).getByText('Disabled')).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Enable' }));

    expect(server.calls.some((call) => call.startsWith('PATCH'))).toBe(true);
    expect(server.roles[0]?.isDisabled).toBe(false);
  });
});
