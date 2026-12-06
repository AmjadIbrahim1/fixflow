import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';

import { Providers } from '@/app/providers';
import { createAppRouter } from '@/app/router';
import { setupI18n } from '@/i18n';
import { closeReporter, setCrashReporter } from '@/lib/crash-reporter';
import { readWebSentryEnv } from '@/lib/sentry-env';

import '@/styles/globals.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root is missing from index.html');
}

/**
 * Bootstraps the app.
 *
 * i18n is awaited before the first render so no component ever paints a raw
 * translation key. The cost is one microtask, since the resources are bundled
 * rather than fetched. Telemetry is installed first and synchronously: a crash
 * during i18n setup is exactly the kind of failure nobody can report by hand.
 */
async function bootstrap(): Promise<void> {
  /**
   * Telemetry is loaded only when the build was given a DSN (2026-12-06).
   *
   * The reporter module imports `@sentry/react`, which was the largest single
   * contributor to the entry bundle — paid by every visitor, including the ones
   * reading the landing page on a deployment that reports nothing. The env is
   * read from a module with no SDK import, and the reporter arrives in its own
   * chunk only when it will actually be used.
   */
  const sentryEnv = readWebSentryEnv();
  if (sentryEnv.dsn !== undefined) {
    const { setupSentry } = await import('@/lib/sentry');
    // One instance, two consumers: the router's error boundary reports through
    // the seam, and `reportRequestFailure` (the query client's 5xx hook) reads the
    // module-level reporter this installs.
    setCrashReporter(setupSentry(sentryEnv));
  }

  // A report produced as the page is discarded would otherwise sit in the
  // buffer. `pagehide` fires on navigation and on a tab close, and unlike
  // `beforeunload` it does not block the page or need a return value.
  window.addEventListener('pagehide', () => {
    void closeReporter();
  });

  const i18n = await setupI18n();
  const router = createAppRouter();

  createRoot(container as HTMLElement).render(
    <StrictMode>
      <Providers i18n={i18n}>
        <RouterProvider router={router} />
      </Providers>
    </StrictMode>,
  );
}

void bootstrap();
