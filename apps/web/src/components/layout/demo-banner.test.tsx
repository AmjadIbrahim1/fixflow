import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { initReactI18next, I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DemoBanner } from './demo-banner';

import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import { createQueryClient } from '@/lib/query-client';

/**
 * The demo notice (P15).
 *
 * Four behaviours worth pinning, because each one is a decision rather than an
 * implementation detail: it appears only when the **server** says this is a demo,
 * it says nothing while the answer is in flight, it can be dismissed for the
 * session, and its copy exists in both languages — a banner that reads as English
 * on an Arabic page is the failure a translation file is supposed to prevent.
 */
const resources = { en: { translation: en }, ar: { translation: ar } };

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function renderBanner() {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <DemoBanner />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

function stubStatus(body: unknown, status = 200): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  void i18n.changeLanguage('en');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DemoBanner', () => {
  it('explains the email situation when the server is a demo', async () => {
    stubStatus({ demoMode: true });

    renderBanner();

    const banner = await screen.findByTestId('demo-banner');
    expect(banner).toHaveTextContent(/Live production demo/i);
    expect(banner).toHaveTextContent(/Resend/i);
    expect(banner).toHaveTextContent(/activated immediately/i);
  });

  it('renders nothing for a deployment that is not a demo', async () => {
    stubStatus({ demoMode: false });

    renderBanner();

    await waitFor(() => {
      expect(screen.queryByTestId('demo-banner')).toBeNull();
    });
  });

  it('renders nothing when the status request fails', async () => {
    // A network blip must not announce a limitation the deployment may not have.
    stubStatus({ error: 'boom' }, 500);

    renderBanner();

    await waitFor(() => {
      expect(screen.queryByTestId('demo-banner')).toBeNull();
    });
  });

  it('stays dismissed for the session, and only for the session', async () => {
    stubStatus({ demoMode: true });
    const user = userEvent.setup();

    renderBanner();
    await user.click(await screen.findByTestId('demo-banner-dismiss'));

    expect(screen.queryByTestId('demo-banner')).toBeNull();
    expect(window.sessionStorage.getItem('fixflow.demo-banner.dismissed')).toBe('1');

    // A later mount in the same session keeps it closed; clearing the session
    // (a new tab, tomorrow) brings the notice back.
    const second = renderBanner();
    expect(screen.queryByTestId('demo-banner')).toBeNull();
    second.unmount();

    window.sessionStorage.clear();
    renderBanner();
    expect(await screen.findByTestId('demo-banner')).toBeInTheDocument();
  });

  it('speaks Arabic on an Arabic page', async () => {
    stubStatus({ demoMode: true });
    await i18n.changeLanguage('ar');

    renderBanner();

    expect(await screen.findByTestId('demo-banner')).toHaveTextContent(/نسخة عرض حيّة/);
  });
});
