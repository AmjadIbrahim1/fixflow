import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppContextMenu } from './app-context-menu';

import { SessionProvider } from '@/features/auth/session-context';
import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';

/**
 * The signed-in quick-navigation menu (owner request, 2026-12-05).
 *
 * Three guarantees: it opens for a member anywhere on the page, it never opens for
 * a visitor, and it keeps out of the way of a text field (where right-click means
 * paste). Escape is the way out, and the first destination takes focus so the menu
 * is usable from the keyboard.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'ar',
  fallbackLng: 'ar',
  resources,
  interpolation: { escapeValue: false },
});

const user = {
  id: '01a21d2a-1d58-723f-9edc-5dba74a3905d',
  email: 'mona@example.test',
  name: 'منى عبد الرحمن',
  locale: 'ar',
  emailVerifiedAt: '2026-11-27T09:00:00.000Z',
  activeTenantId: '01a21d2a-1d58-723f-9edc-5dba74a3905e',
};

const membership = {
  data: {
    membershipId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
    status: 'active',
    organization: {
      id: '01a21d2a-1d58-723f-9edc-5dba74a3905e',
      name: 'نايل للمرافق',
      slug: 'nile',
    },
    roles: [
      { id: '018f0000-0000-7000-8000-000000000201', name: 'مدير المؤسسة', systemKey: 'org_admin' },
    ],
    joinedAt: '2026-11-27T09:00:00.000Z',
  },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function mockApi(signedIn: boolean) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/auth/me')) {
      return signedIn ? json(user) : json({ error: { code: 'UNAUTHORIZED' } }, 401);
    }
    if (url.includes('/memberships/me')) return json(membership);
    throw new Error(`unexpected request: ${url}`);
  });
}

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}</span>;
}

function renderMenu() {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <SessionProvider>
          <MemoryRouter initialEntries={['/']}>
            <input aria-label="حقل نصي" />
            <AppContextMenu />
            <LocationProbe />
          </MemoryRouter>
        </SessionProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/** Waits until the session and the roster have been read, so the listener is on. */
async function waitForSession(fetchSpy: ReturnType<typeof mockApi>): Promise<void> {
  await waitFor(() => {
    const calls = fetchSpy.mock.calls.map(([input]) => String(input));
    expect(calls.some((url) => url.includes('/memberships/me'))).toBe(true);
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('signed in', () => {
  it('opens on right-click and lists the destinations plus sign out', async () => {
    const fetchSpy = mockApi(true);
    renderMenu();
    await waitForSession(fetchSpy);

    fireEvent.contextMenu(document.body, { clientX: 40, clientY: 60 });

    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(screen.getByText('منى عبد الرحمن')).toBeInTheDocument();
    expect(screen.getByText('نايل للمرافق')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /طلبات الصيانة/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /تسجيل الخروج/ })).toBeInTheDocument();
  });

  it('focuses the first destination and closes on Escape', async () => {
    const fetchSpy = mockApi(true);
    renderMenu();
    await waitForSession(fetchSpy);

    fireEvent.contextMenu(document.body, { clientX: 40, clientY: 60 });

    const first = await screen.findByRole('menuitem', { name: /لوحة المتابعة/ });
    expect(first).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps the native menu inside a text field', async () => {
    const fetchSpy = mockApi(true);
    renderMenu();
    await waitForSession(fetchSpy);

    fireEvent.contextMenu(screen.getByLabelText('حقل نصي'), { clientX: 10, clientY: 10 });

    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('survives scrolling inside its own list', async () => {
    /**
     * The regression (2026-12-05): the panel scrolls — thirteen destinations do
     * not fit a short screen — and a document-level `scroll` listener dismissed it
     * on the first notch of the wheel or drag of the scrollbar, so the hidden
     * destinations could never be reached.
     */
    const fetchSpy = mockApi(true);
    renderMenu();
    await waitForSession(fetchSpy);

    fireEvent.contextMenu(document.body, { clientX: 40, clientY: 60 });
    const menu = await screen.findByRole('menu');

    fireEvent.scroll(menu);
    fireEvent.scroll(document);
    fireEvent.scroll(window);

    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('closes when the pointer goes down outside', async () => {
    const fetchSpy = mockApi(true);
    renderMenu();
    await waitForSession(fetchSpy);

    fireEvent.contextMenu(document.body, { clientX: 40, clientY: 60 });
    expect(await screen.findByRole('menu')).toBeInTheDocument();

    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('navigates from a destination and closes behind it', async () => {
    const fetchSpy = mockApi(true);
    renderMenu();
    await waitForSession(fetchSpy);

    fireEvent.contextMenu(document.body, { clientX: 40, clientY: 60 });
    fireEvent.click(await screen.findByRole('menuitem', { name: /طلبات الصيانة/ }));

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/app/requests');
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('signed out', () => {
  it('does not open for a visitor', async () => {
    const fetchSpy = mockApi(false);
    renderMenu();

    // The identity probe has answered; there is no session to build a menu from.
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    fireEvent.contextMenu(document.body, { clientX: 40, clientY: 60 });

    expect(screen.queryByRole('menu')).toBeNull();
  });
});
