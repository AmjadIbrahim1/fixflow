import { Bell, CheckCheck, Settings, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { NotificationItem } from './notification-item';
import { useNotificationMutations, useNotifications, useUnreadCount } from './use-notifications';

import { Button } from '@/components/ui/button';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { useSocket } from '@/hooks/use-socket';
import { cn } from '@/lib/cn';

/**
 * The bell in the app header (P8-T5).
 *
 * Three signals live here, and they are deliberately distinct:
 *
 *  - **the count** is the unread number from REST, refetched whenever
 *    `notification.created` arrives (see `useRealtimeInvalidation`);
 *  - **the dot** is the "new updates" marker: it appears when the socket
 *    reconnected after being down, because events published during the outage were
 *    never delivered (edge Q77) and the badge is how the user learns to look;
 *  - **the panel** is where reading happens, and opening it clears the dot.
 *
 * The panel is a non-modal disclosure rather than a Radix dialog: it must not trap
 * focus or block the page underneath, and the header is the one place a user is
 * most likely to click elsewhere mid-read.
 */
export function NotificationBell() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const unread = useUnreadCount(organizationId);
  const { markRead, markAllRead } = useNotificationMutations(organizationId);
  const { status, generation } = useSocket();

  const [open, setOpen] = useState(false);
  // Generation the user has already looked at. Kept here rather than in the store
  // because "seen" is per-tab UI state, not connection state.
  const [seenGeneration, setSeenGeneration] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);

  // The list is fetched when the panel opens, not on every page load.
  const list = useNotifications(organizationId, { limit: 8 }, { enabled: open });

  const count = unread.data?.count ?? 0;
  const hasNewUpdates = generation > seenGeneration;

  const toggle = useCallback(() => {
    setOpen((current) => {
      if (!current) setSeenGeneration(generation);
      return !current;
    });
  }, [generation]);

  const close = useCallback(() => setOpen(false), []);

  // A reconnect while the panel is already open needs no dot: the invalidation
  // hook has just refetched the very list on screen. Keeping the marker for that
  // case would point at updates the user is looking at.
  useEffect(() => {
    if (open) setSeenGeneration(generation);
  }, [open, generation]);

  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event: PointerEvent): void => {
      if (containerRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const rows = list.data?.data ?? [];

  return (
    <div ref={containerRef} className="relative">
      <Button
        variant="ghost"
        size="icon"
        onClick={toggle}
        aria-label={t('notifications.title')}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="notification-bell"
      >
        <Bell />
        {count > 0 ? (
          <span
            data-testid="unread-badge"
            className="absolute -top-1 -end-1 grid min-w-4 place-items-center rounded-full bg-[var(--color-danger)] px-1 text-[10px] font-semibold leading-4 text-white"
          >
            {count > 99 ? '99+' : count}
          </span>
        ) : null}
        {hasNewUpdates ? (
          <span
            data-testid="realtime-new-updates"
            title={t('notifications.newUpdatesHint')}
            className="absolute bottom-1 end-1 size-2 rounded-full bg-[var(--color-info)] ring-2 ring-[var(--color-surface)]"
          >
            <span className="sr-only">{t('notifications.newUpdates')}</span>
          </span>
        ) : null}
      </Button>

      {open ? (
        <div
          role="dialog"
          aria-label={t('notifications.title')}
          className={cn(
            'absolute end-0 top-full z-50 mt-2 flex w-[min(22rem,calc(100vw-2rem))] flex-col',
            'rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg',
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
            <span className="text-sm font-semibold text-[var(--color-ink)]">
              {t('notifications.title')}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={count === 0 || markAllRead.isPending}
              onClick={() => markAllRead.mutate()}
            >
              <CheckCheck aria-hidden="true" />
              {t('notifications.markAllRead')}
            </Button>
          </div>

          {status === 'disconnected' || status === 'error' ? (
            <p className="flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-ink-subtle)]">
              <WifiOff aria-hidden="true" className="size-3.5" />
              {t('notifications.realtimeOffline')}
            </p>
          ) : null}

          {list.isPending ? (
            <p className="px-3 py-6 text-center text-sm text-[var(--color-ink-subtle)]">
              {t('state.loading')}
            </p>
          ) : list.isError ? (
            <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
              <p className="text-sm text-[var(--color-danger)]">{t('state.error')}</p>
              <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
                {t('state.retry')}
              </Button>
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col gap-1 px-3 py-6 text-center">
              <p className="text-sm font-medium text-[var(--color-ink)]">
                {t('notifications.empty')}
              </p>
              <p className="text-xs text-[var(--color-ink-subtle)]">
                {t('notifications.emptyHint')}
              </p>
            </div>
          ) : (
            <ul className="flex max-h-80 flex-col gap-0.5 overflow-y-auto p-1.5">
              {rows.map((row) => (
                <li key={row.id}>
                  <NotificationItem
                    notification={row}
                    onOpen={(notification) => {
                      if (notification.readAt === null) markRead.mutate(notification.id);
                      setOpen(false);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-center justify-between border-t border-[var(--color-border)] px-2 py-1.5">
            <Button variant="ghost" size="sm" asChild>
              <Link to="/app/notifications" onClick={close}>
                {t('notifications.viewAll')}
              </Link>
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/app/settings/notifications" onClick={close}>
                <Settings aria-hidden="true" />
                {t('notifications.settings')}
              </Link>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
