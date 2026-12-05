import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PublicHeader } from './public-header';

import { SessionProvider } from '@/features/auth/session-context';
import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';

/**
 * The public header's account entry (regression, 2026-12-05).
 *
 * The bug: the header rendered "تسجيل الدخول" unconditionally, so a signed-in
 * person returning to the landing page was offered a sign-in — and the link led to
 * a working login form. These tests pin the three states: a session shows the
 * person's name and a link into the workspace, no session keeps the sign-in link,
 * and the moment between the two shows neither.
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

function renderHeader() {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <SessionProvider>
          <MemoryRouter initialEntries={['/']}>
            <PublicHeader />
          </MemoryRouter>
        </SessionProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('signed in', () => {
  it('shows the account holder’s name instead of the sign-in link', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(user), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    renderHeader();

    const account = await screen.findByRole('link', { name: /منى عبد الرحمن/ });
    expect(account).toHaveAttribute('href', '/app');
    expect(screen.queryByRole('link', { name: /تسجيل الدخول/ })).toBeNull();
  });
});

describe('signed out', () => {
  it('keeps the sign-in link', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    renderHeader();

    const signIn = await screen.findByRole('link', { name: /تسجيل الدخول/ });
    expect(signIn).toHaveAttribute('href', '/login');
  });
});

describe('while the session is being resolved', () => {
  it('shows neither, so the entry never flips under the cursor', async () => {
    let answer: ((response: Response) => void) | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );

    renderHeader();

    expect(screen.queryByRole('link', { name: /تسجيل الدخول/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /منى عبد الرحمن/ })).toBeNull();

    // Let the query finish so React can settle before the test ends.
    answer?.(
      new Response(JSON.stringify(user), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await screen.findByRole('link', { name: /منى عبد الرحمن/ });
  });
});
