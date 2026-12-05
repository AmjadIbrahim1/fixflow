import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';

import { Providers } from '@/app/providers';
import { createAppRouter } from '@/app/router';
import { setupI18n } from '@/i18n';
import { closeSentry, readWebSentryEnv, setupSentry } from '@/lib/sentry';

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
  setupSentry(readWebSentryEnv());

  // A report produced as the page is discarded would otherwise sit in the
  // buffer. `pagehide` fires on navigation and on a tab close, and unlike
  // `beforeunload` it does not block the page or need a return value.
  window.addEventListener('pagehide', () => {
    void closeSentry();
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
