import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import JoinPage from './join-page';
import LoginPage from './login-page';
import PendingPage from './pending-page';
import RegisterPage from './register-page';
import VerifyEmailPage from './verify-email-page';

import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';

/**
 * The authentication screens, end to end against a mocked network (P3-T10).
 *
 * `fetch` is stubbed rather than the api module: the real client, the real hooks,
 * and the real query cache are exercised, so a wrong URL, a missing
 * `credentials: 'include'`, or an unmapped error code fails here instead of in
 * the browser.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname + location.search}</span>;
}

function renderAt(ui: React.ReactElement, path = '/') {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          {ui}
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

interface Stub {
  status: number;
  body?: unknown;
}

/** Routes by path suffix so the order of calls does not matter. */
function mockFetch(routes: Record<string, Stub | (() => Stub)>): void {
  /**
   * `/demo/status` is asked by the register screen on mount (P13-T12). Every test
   * that does not care about that note gets the production answer — 404, no demo —
   * so the only tests that see it are the ones that ask for it.
   */
  const all: Record<string, Stub | (() => Stub)> = {
    '/demo/status': { status: 404, body: { error: { code: 'NOT_FOUND' } } },
    ...routes,
  };

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    const match = Object.keys(all).find((path) => url.includes(path));
    if (match === undefined) throw new Error(`unexpected request: ${url}`);

    const entry = all[match];
    if (entry === undefined) throw new Error(`unexpected request: ${url}`);
    const stub = typeof entry === 'function' ? entry() : entry;
    return new Response(stub.body === undefined ? null : JSON.stringify(stub.body), {
      status: stub.status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

const me = {
  id: '01a21d2a-1d58-723f-9edc-5dba74a3905d',
  email: 'mona@example.test',
  name: 'Mona',
  locale: 'en',
  emailVerifiedAt: '2026-11-27T09:00:00.000Z',
  activeTenantId: '01a21d2a-1d58-723f-9edc-5dba74a3905e',
};

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('sign in', () => {
  it('offers the seeded demo accounts and fills the form with one of them', async () => {
    // A demo deployment answers `/demo/status` before anybody types.
    mockFetch({ '/demo/status': { status: 200, body: { demoMode: true } } });

    renderAt(<LoginPage />, '/login');

    expect(await screen.findByTestId('demo-accounts')).toBeInTheDocument();
    expect(screen.getByText('owner@acme.example.com')).toBeInTheDocument();
    expect(screen.getByText('pm@acme.example.com')).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: 'Use the demo account owner@acme.example.com' }),
    );

    expect(screen.getByLabelText(/email/i)).toHaveValue('owner@acme.example.com');
    expect(screen.getByLabelText(/password/i)).toHaveValue('FixFlow!Demo2026');
  });

  it('keeps the demo accounts off a deployment that is not a demo', async () => {
    // The default stub is the production answer: 404, so no block, no password.
    mockFetch({});

    renderAt(<LoginPage />, '/login');

    await waitFor(() => {
      expect(screen.queryByTestId('demo-accounts')).not.toBeInTheDocument();
    });
  });

  it('shows the translated reason a password was refused', async () => {
    mockFetch({
      '/auth/login': {
        status: 401,
        body: { error: { code: 'INVALID_CREDENTIALS', message: 'بيانات غير صحيحة' } },
      },
    });

    renderAt(<LoginPage />, '/login');

    await userEvent.type(screen.getByLabelText(/email/i), 'mona@example.test');
    await userEvent.type(screen.getByLabelText(/password/i), 'wrong password');
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }));

    // The interface language, never the server's prose.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The email or password is incorrect.',
    );
  });

  it('returns to the page the guard interrupted', async () => {
    mockFetch({ '/auth/login': { status: 200, body: { userId: me.id, activeTenantId: null } } });

    renderAt(<LoginPage />, '/login?next=%2Fapp%2Frequests');

    await userEvent.type(screen.getByLabelText(/email/i), 'mona@example.test');
    await userEvent.type(screen.getByLabelText(/password/i), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/app/requests');
    });
  });
});

describe('registration', () => {
  it('sends the user to the confirmation screen instead of signing them in', async () => {
    mockFetch({
      '/auth/register': { status: 201, body: { userId: me.id, requiresEmailVerification: true } },
    });

    renderAt(<RegisterPage />, '/register');

    await userEvent.type(screen.getByLabelText(/name/i), 'Mona');
    await userEvent.type(screen.getByLabelText(/email/i), 'mona@example.test');
    await userEvent.type(screen.getByLabelText(/password/i), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/verify-email?sent=1');
    });
  });

  it('reports a taken address without losing what was typed', async () => {
    mockFetch({
      '/auth/register': { status: 409, body: { error: { code: 'EMAIL_TAKEN', message: 'مكرر' } } },
    });

    renderAt(<RegisterPage />, '/register');

    await userEvent.type(screen.getByLabelText(/name/i), 'Mona');
    await userEvent.type(screen.getByLabelText(/email/i), 'mona@example.test');
    await userEvent.type(screen.getByLabelText(/password/i), 'correct horse battery');
    await userEvent.click(screen.getByRole('button', { name: /create account/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That address already has an account',
    );
    expect(screen.getByLabelText(/email/i)).toHaveValue('mona@example.test');
  });

  it('tells the user on the confirmation screen where the link went', async () => {
    mockFetch({});

    renderAt(<VerifyEmailPage />, '/verify-email?sent=1&email=mona%40example.test');

    expect(
      await screen.findByText(/we sent a confirmation link to mona@example\.test/i),
    ).toBeInTheDocument();
  });

  /**
   * The demo path (P13-T12, 2026-12-06). A visitor with no mailbox must be able to
   * finish, and must be told why before they type.
   */
  describe('demo deployment', () => {
    it('says on the form that no email is needed', async () => {
      mockFetch({ '/demo/status': { status: 200, body: { demoMode: true } } });

      renderAt(<RegisterPage />, '/register');

      expect(await screen.findByTestId('demo-note')).toHaveTextContent(
        /without the Resend email step/i,
      );
    });

    it('shows no note when the server is not a demo', async () => {
      mockFetch({});

      renderAt(<RegisterPage />, '/register');

      // The 404 default from `mockFetch`: the note must not be a promise the
      // deployment cannot keep.
      await waitFor(() => {
        expect(screen.queryByTestId('demo-note')).toBeNull();
      });
    });

    it('goes straight to sign-in when the account came back verified', async () => {
      mockFetch({
        '/demo/status': { status: 200, body: { demoMode: true } },
        '/auth/register': {
          status: 201,
          body: { userId: me.id, requiresEmailVerification: false },
        },
      });

      renderAt(<RegisterPage />, '/register');

      await userEvent.type(screen.getByLabelText(/name/i), 'Mona');
      await userEvent.type(screen.getByLabelText(/email/i), 'mona@example.test');
      await userEvent.type(screen.getByLabelText(/password/i), 'correct horse battery');
      await userEvent.click(screen.getByRole('button', { name: /create account/i }));

      await waitFor(() => {
        expect(screen.getByTestId('location')).toHaveTextContent('/login?created=1');
      });
    });

    it('confirms the new account on the sign-in screen', async () => {
      mockFetch({});

      renderAt(<LoginPage />, '/login?created=1&email=mona%40example.test');

      expect(await screen.findByText('Your account is ready. Sign in now.')).toBeInTheDocument();
    });
  });
});

describe('email confirmation', () => {
  it('spends the token and says so', async () => {
    mockFetch({ '/auth/verify-email': { status: 200, body: { verified: true } } });

    renderAt(<VerifyEmailPage />, '/verify-email?token=abc123abc123abc123abc123');

    expect(await screen.findByText(/your address is confirmed/i)).toBeInTheDocument();
  });

  it('explains that a used link cannot be used again', async () => {
    mockFetch({
      '/auth/verify-email': {
        status: 410,
        body: { error: { code: 'TOKEN_USED', message: 'مستخدم' } },
      },
    });

    renderAt(<VerifyEmailPage />, '/verify-email?token=abc123abc123abc123abc123');

    expect(await screen.findByRole('alert')).toHaveTextContent('This link was already used.');
  });
});

describe('pending membership', () => {
  it('reports the status and offers nothing that needs a tenant', async () => {
    mockFetch({
      '/auth/me': { status: 200, body: me },
      '/memberships/me': {
        status: 200,
        body: {
          data: {
            membershipId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
            status: 'pending',
            organization: { id: me.activeTenantId, name: 'Al Nile Tower', slug: 'al-nile-tower' },
            roles: [],
            joinedAt: null,
          },
        },
      },
    });

    renderAt(<PendingPage />, '/pending');

    expect(await screen.findByText('Al Nile Tower')).toBeInTheDocument();
    expect(screen.getByText('Awaiting approval')).toBeInTheDocument();

    // The screen's whole job is to not offer work: no request, no creation.
    expect(screen.queryByRole('button', { name: /request|create/i })).toBeNull();
    expect(screen.getByRole('button', { name: /sign out/i })).toBeInTheDocument();
  });
});

describe('joining an organization', () => {
  it('restores a draft typed before the session expired', async () => {
    localStorage.setItem(
      'ff-draft:join-organization',
      JSON.stringify({ query: 'nile', orgName: 'Al Nile', orgSlug: 'al-nile' }),
    );
    mockFetch({
      '/auth/me': { status: 200, body: me },
      '/memberships/me': { status: 200, body: { data: null } },
    });

    renderAt(<JoinPage />, '/join');

    expect(await screen.findByDisplayValue('nile')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Al Nile')).toBeInTheDocument();
    expect(screen.getByDisplayValue('al-nile')).toBeInTheDocument();
  });

  it('searches the directory and sends a join request', async () => {
    mockFetch({
      '/auth/me': { status: 200, body: me },
      '/memberships/me': { status: 200, body: { data: null } },
      '/organizations/search': {
        status: 200,
        body: {
          results: [
            { id: '01a21d2a-1d58-723f-9edc-5dba74a39060', name: 'Al Nile Tower', slug: 'al-nile' },
          ],
        },
      },
      '/memberships/join': { status: 202, body: { accepted: true } },
    });

    renderAt(<JoinPage />, '/join');

    // Wait for the screen: both session queries have to answer before the form
    // exists, so a synchronous lookup races the network.
    const searchField = await screen.findByLabelText(/search by name/i);
    await userEvent.type(searchField, 'nile');
    await userEvent.click(screen.getByRole('button', { name: /^search$/i }));

    const row = await screen.findByText('Al Nile Tower');
    expect(row).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /ask to join/i }));

    expect(await screen.findByText(/your request reached/i)).toBeInTheDocument();
  });
});
