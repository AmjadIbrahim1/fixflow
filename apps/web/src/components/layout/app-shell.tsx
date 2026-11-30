import { Menu, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';

import { UserMenu } from './user-menu';

import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { navItemsFor } from '@/components/layout/nav-items';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { Button } from '@/components/ui/button';
import { useMembership } from '@/features/auth/use-session';
import { NotificationBell } from '@/features/notifications/notification-bell';
import { useRealtimeInvalidation } from '@/hooks/realtime-invalidation';
import { cn } from '@/lib/cn';

/**
 * The application shell.
 *
 * The sidebar sits on the *inline start*, so it is on the right in Arabic and
 * the left in English without a direction-specific branch: `border-e` and
 * `inset-inline-start` resolve against `dir`. That is the whole RTL strategy —
 * one layout, logical properties, no mirrored copy of the CSS.
 */
export function AppShell() {
  const { t } = useTranslation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const membership = useMembership(true);
  const items = navItemsFor((membership.data?.roles ?? []).map((role) => role.systemKey ?? ''));

  // One socket per tab, wired to the query cache here rather than per page: every
  // screen benefits from invalidation, and this is the only component mounted on
  // all of them.
  useRealtimeInvalidation();

  return (
    <div className="flex min-h-dvh bg-[var(--color-canvas)]">
      {/* Sidebar: fixed on desktop, an overlay sheet below the lg breakpoint. */}
      <aside
        className={cn(
          'fixed inset-y-0 start-0 z-40 flex w-64 flex-col border-e border-[var(--color-border)] bg-[var(--color-surface)] transition-transform duration-200',
          'lg:static lg:translate-x-0 lg:transform-none',
          mobileOpen ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full lg:!translate-x-0',
        )}
        aria-label={t('nav.dashboard')}
      >
        <div className="flex h-16 items-center gap-2 border-b border-[var(--color-border)] px-5">
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-md bg-[var(--color-primary)] text-sm font-bold text-[var(--color-primary-ink)]"
          >
            FF
          </span>
          <div className="flex flex-col leading-tight">
            <span className="text-sm font-semibold text-[var(--color-ink)]">{t('app.name')}</span>
            <span className="text-[11px] text-[var(--color-ink-subtle)]">{t('app.tagline')}</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="ms-auto lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label={t('actions.close')}
          >
            <X />
          </Button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3">
          <ul className="flex flex-col gap-1">
            {items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-[var(--color-primary-soft)] text-[var(--color-primary)]'
                        : 'text-[var(--color-ink-muted)] hover:bg-[var(--color-surface-raised)] hover:text-[var(--color-ink)]',
                    )
                  }
                >
                  <item.icon className="size-4 shrink-0" aria-hidden="true" />
                  <span>{t(item.labelKey)}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      {/* Scrim for the mobile drawer. Hidden from assistive tech: the close
          button inside the panel is the labelled control. */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-30 bg-black/40 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface)]/95 px-4 backdrop-blur sm:px-6">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label={t('nav.dashboard')}
            aria-expanded={mobileOpen}
          >
            <Menu />
          </Button>

          <div className="flex-1" />

          <NotificationBell />
          <LanguageSwitcher />
          <ThemeToggle />
          <UserMenu />
        </header>

        <main className="flex-1 p-4 sm:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
