import { CheckCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NotificationItem } from './notification-item';
import { useNotificationFeed, useNotificationMutations, useUnreadCount } from './use-notifications';

import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { cn } from '@/lib/cn';

/**
 * The full inbox (P8-T5).
 *
 * The bell's panel shows the last eight rows; this is where the rows that did not
 * fit live. The two share `NotificationItem`, so a notification reads the same in
 * both places — and unread ones stay marked, because "unread" is a property of the
 * row, not of the widget that rendered it.
 */
export default function NotificationsPage() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const [unreadOnly, setUnreadOnly] = useState(false);

  const feed = useNotificationFeed(organizationId, unreadOnly);
  const unread = useUnreadCount(organizationId);
  const { markRead, markAllRead } = useNotificationMutations(organizationId);

  const rows = (feed.data?.pages ?? []).flatMap((page) => page.data);
  const count = unread.data?.count ?? 0;

  const filters = [
    { value: false, label: t('notifications.filterAll') },
    { value: true, label: t('notifications.filterUnread') },
  ] as const;

  return (
    <Page
      title={t('notifications.title')}
      description={t('notifications.pageDescription')}
      actions={
        <Button
          variant="secondary"
          onClick={() => markAllRead.mutate()}
          disabled={count === 0 || markAllRead.isPending}
        >
          <CheckCheck aria-hidden="true" />
          {t('notifications.markAllRead')}
        </Button>
      }
    >
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t('actions.filter')}
      >
        {filters.map((filter) => (
          <Button
            key={String(filter.value)}
            variant={unreadOnly === filter.value ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={unreadOnly === filter.value}
            onClick={() => setUnreadOnly(filter.value)}
          >
            {filter.label}
          </Button>
        ))}
      </div>

      {feed.isPending ? (
        <p className="text-sm text-[var(--color-ink-subtle)]">{t('state.loading')}</p>
      ) : feed.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-[var(--color-danger)]">{t('state.error')}</p>
          <Button variant="secondary" size="sm" onClick={() => void feed.refetch()}>
            {t('state.retry')}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--color-border-strong)] px-4 py-10 text-center">
          <p className="text-sm font-medium text-[var(--color-ink)]">{t('notifications.empty')}</p>
          <p className="mt-1 text-xs text-[var(--color-ink-subtle)]">
            {t('notifications.emptyHint')}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-1" data-testid="notification-list">
          {rows.map((row) => (
            <li key={row.id}>
              <NotificationItem
                notification={row}
                className={cn('border border-[var(--color-border)]')}
                onOpen={(notification) => {
                  if (notification.readAt === null) markRead.mutate(notification.id);
                }}
              />
            </li>
          ))}
        </ul>
      )}

      {feed.hasNextPage ? (
        <Button
          variant="secondary"
          onClick={() => void feed.fetchNextPage()}
          disabled={feed.isFetchingNextPage}
          className="self-center"
        >
          {t('notifications.loadMore')}
        </Button>
      ) : null}
    </Page>
  );
}
