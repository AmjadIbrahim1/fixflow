import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LoginPage from './login-page';
import RegisterPage from './register-page';

import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { SessionProvider } from '@/session/session-context';

/**
 * A signed-in person is not shown the sign-in or registration form.
 *
 * This was the second half of the 2026-12-05 defect: the landing page's header
 * offered "تسجيل الدخول" to someone who was signed in, and following it opened a
 * usable login form. The header now hides it, and these routes refuse to render a
 * form when the session already exists.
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

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname + location.search}</span>;
}

function renderAt(ui: React.ReactElement, path: string) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <SessionProvider>
          <MemoryRouter initialEntries={[path]}>
            {ui}
            <LocationProbe />
          </MemoryRouter>
        </SessionProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function mockSession(status: number, body?: unknown): void {
  /**
   * A **fresh** `Response` per call (2026-12-06): a response body can be read once,
   * and the register screen now asks two questions on mount (`/auth/me` and
   * `/demo/status`). One shared object made the second reader fail with "Body is
   * unusable", which looked like a session that never resolved.
   */
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('/demo/status')) {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('sign-in page', () => {
  it('sends a signed-in visitor to the page they originally asked for', async () => {
    mockSession(200, user);

    renderAt(<LoginPage />, '/login?next=%2Fapp%2Frequests');

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent('/app/requests');
    });
  });

  it('defaults to the app when there is no next target', async () => {
    mockSession(200, user);

    renderAt(<LoginPage />, '/login');

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/app$/);
    });
  });

  it('keeps the form for a visitor who is not signed in', async () => {
    mockSession(401, { error: { code: 'UNAUTHORIZED' } });

    renderAt(<LoginPage />, '/login');

    expect(await screen.findByLabelText('البريد الإلكتروني')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/login');
  });
});

describe('registration page', () => {
  it('sends a signed-in visitor to the app', async () => {
    mockSession(200, user);

    renderAt(<RegisterPage />, '/register');

    await waitFor(() => {
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/app$/);
    });
  });
});
