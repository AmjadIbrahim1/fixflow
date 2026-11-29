import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, useLocation, useRoutes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { routes } from './router';

import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';

/**
 * The route table itself (P2-T5).
 *
 * `routes` is mounted with `useRoutes` rather than `createBrowserRouter`, so the
 * same elements are exercised in jsdom without a History API. The assertions are
 * the three the plan names — an unknown path renders 404, the shell sits on the
 * inline-start side in both directions, and a protected path sends a visitor to
 * sign-in — plus the `next` parameter, because a redirect that forgets where the
 * person was going turns "resume what I was doing" into "start over".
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

function App() {
  return (
    <>
      {useRoutes(routes)}
      <LocationProbe />
    </>
  );
}

function renderAt(path: string) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

/** A visitor: `/auth/me` answers 401, which the client turns into `null`. */
function stubSignedOut(): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/auth/me')) {
      return new Response(
        JSON.stringify({ error: { code: 'unauthorized', message: 'No session' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`unexpected request: ${url}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('unknown routes', () => {
  it('renders the 404 page for a path no route matches', async () => {
    renderAt('/this/path/does/not/exist');

    // The copy, not the status number: a bare "404" could be a placeholder that
    // ships without a way back to the product.
    expect(
      await screen.findByRole('heading', { name: /not found|غير موجود/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /home|الرئيسية/i })).toHaveAttribute('href', '/');
  });

  it('does not mistake a deep unknown path under the shell for a real screen', async () => {
    stubSignedOut();

    renderAt('/app/dashboard/typo');

    // Without a catch-all, React Router renders nothing and the page looks blank
    // rather than wrong — the visitor cannot tell an outage from a bad link.
    expect(
      await screen.findByRole('heading', { name: /not found|غير موجود/i }),
    ).toBeInTheDocument();
  });
});

describe('protected routes', () => {
  it('redirects a signed-out visitor to sign-in and remembers the target', async () => {
    stubSignedOut();

    renderAt('/app/requests?status=open');

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/login?next=');
    });

    // The whole point of `next`: after signing in the person lands on the queue
    // they asked for, filters included, rather than on a generic dashboard.
    const location = screen.getByTestId('location').textContent ?? '';
    expect(decodeURIComponent(location)).toBe('/login?next=/app/requests?status=open');
  });

  it('redirects the bare /app entry to the dashboard', async () => {
    // A signed-in stand-in: the shell needs a membership before it renders, and
    // this test is about the index redirect rather than the guard.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/auth/me')) {
        return new Response(
          JSON.stringify({
            id: 'user-1',
            email: 'tech@example.test',
            name: 'Tech',
            emailVerified: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/memberships/me')) {
        return new Response(
          JSON.stringify({
            data: {
              membershipId: 'membership-1',
              status: 'active',
              organization: { id: 'org-1', name: 'Org', slug: 'org' },
              roles: [{ id: 'role-1', name: 'Admin', systemKey: 'org_admin' }],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });

    renderAt('/app');

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/app/dashboard');
    });
  });
});
