import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppShell } from './app-shell';

import { resources } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';

/**
 * The shell's direction behaviour (P2-T5).
 *
 * The plan asks for "sidebar renders on the inline-start side in both
 * directions". jsdom does not apply Tailwind, so "computed style" would report
 * `auto` for everything and the test would pass against any markup at all. What
 * is asserted instead is the thing that actually decides the outcome: the
 * sidebar is positioned with *logical* utilities (`start-0`, `border-e`) and
 * carries no physical side class. A `left-0` would pin the sidebar to the left in
 * Arabic too, and that is the regression worth catching.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function stubActiveMember(): void {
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
            joinedAt: null,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    // The shell's bell asks for the unread count on every page. Answering it keeps
    // the fetch spy from throwing a request the shell legitimately makes.
    if (url.includes('/notifications/unread-count')) {
      return new Response(JSON.stringify({ count: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  });
}

async function renderShell(language: 'ar' | 'en') {
  await i18n.changeLanguage(language);
  document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';

  stubActiveMember();

  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/app/dashboard']}>
          <AppShell notifications={<span data-testid="bell-stub" />} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

  return screen.findByRole('complementary');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sidebar placement', () => {
  it('positions the sidebar with logical utilities in English', async () => {
    const sidebar = await renderShell('en');

    expect(sidebar.className).toContain('start-0');
    expect(sidebar.className).toContain('border-e');
    expect(sidebar.className).not.toMatch(/\bleft-0\b|\bright-0\b/);
  });

  it('keeps the same logical utilities in Arabic, which is what makes them flip', async () => {
    const sidebar = await renderShell('ar');

    // Identical classes in both directions: the flip comes from `dir` on <html>,
    // not from a direction-specific branch that a later edit could forget.
    expect(sidebar.className).toContain('start-0');
    expect(sidebar.className).toContain('border-e');
    expect(sidebar.className).not.toMatch(/\bleft-0\b|\bright-0\b/);

    expect(document.documentElement.dir).toBe('rtl');
  });

  it('renders every navigation link in both directions', async () => {
    await renderShell('ar');

    // A logical-positioning bug often shows up first as a missing item, because
    // the overflow that hides it is only visible at a real width. These are the
    // labels `ar.json` actually ships, so a renamed key fails here too.
    for (const name of ['لوحة المتابعة', 'طلبات الصيانة', 'العقارات', 'الأصول', 'الإعدادات']) {
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    }
  });
});

describe('language switcher', () => {
  it('names the language it will switch to, not the current one', async () => {
    await renderShell('ar');

    // A button labelled with the *current* language reads as a status, not an
    // action: the user cannot tell what pressing it does.
    const switcher = screen.getByRole('button', { name: /اللغة/ });
    expect(switcher).toHaveAttribute('title', 'English');
  });
});
