import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Toaster } from 'sonner';

import type { i18n as I18nInstance } from 'i18next';

import { SessionProvider } from '@/features/auth/session-context';
import { createQueryClient } from '@/lib/query-client';
import { useThemeStore, watchSystemTheme } from '@/stores/theme-store';

export interface ProvidersProps {
  /** Pre-initialised i18n instance; the entry point awaits setup once. */
  i18n: I18nInstance;
  children: ReactNode;
}

/**
 * Composes every client-side provider.
 *
 * Order matters: i18n wraps the tree so any descendant can translate during its
 * first render, and the query client is created once per mount so a remount
 * does not silently drop the cache.
 */
export function Providers({ i18n, children }: ProvidersProps) {
  const [queryClient] = useState(createQueryClient);
  const syncWithSystem = useThemeStore((state) => state.syncWithSystem);
  const resolvedTheme = useThemeStore((state) => state.resolved);

  useEffect(() => {
    // Following the OS is live, not read once at load: a user who switches their
    // system theme expects this tab to follow without a reload.
    return watchSystemTheme();
  }, [syncWithSystem]);

  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        {/* One session read for the whole app: the public header on the landing
            page and on every authentication screen, the login redirect, and the
            shell's user menu all read the same answer. */}
        <SessionProvider>
          {children}
          <Toaster
            position="bottom-center"
            // Sonner reads the theme from its own prop, not from our CSS class. It
            // must be the *resolved* theme: `"system"` here made the toasts follow
            // the OS, so a user who chose dark on a light machine got light toasts.
            theme={resolvedTheme}
            toastOptions={{ className: 'text-sm' }}
          />
        </SessionProvider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}
