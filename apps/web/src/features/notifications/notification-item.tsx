import {
  AlarmClock,
  BellRing,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  MessageSquare,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import type { Language } from '@/lib/direction';
import type { NotificationSummary } from '@fixflow/contracts';
import type { NotificationType } from '@fixflow/shared';

import { cn } from '@/lib/cn';
import { formatRelative } from '@/lib/format';

/**
 * One inbox row.
 *
 * Shared by the bell panel and the full page so the two cannot disagree about what
 * a notification says. Everything rendered comes from the row's `type` and its
 * `payload` ids — never from a stored sentence: the catalogue translates the type,
 * and the link is built from `requestId`/`workOrderId` if the payload has one.
 * That is why the contract keeps `payload` opaque: it carries ids, not prose.
 */

const ICONS: Record<NotificationType, LucideIcon> = {
  request_created: BellRing,
  request_status_changed: CheckCircle2,
  request_comment: MessageSquare,
  work_order_assigned: Wrench,
  work_order_status_changed: Wrench,
  work_order_reminder: AlarmClock,
  request_resolution_reminder: ClipboardCheck,
  sla_breached: BellRing,
  preventive_blocked: CalendarClock,
};

/**
 * Where this notification points, if anywhere.
 *
 * A payload without `requestId` (an SLA notice, a future system message) still
 * renders; it simply is not a link. Returning `null` rather than guessing is what
 * keeps a broken link out of the inbox.
 */
export function notificationHref(notification: NotificationSummary): string | null {
  const requestId = notification.payload['requestId'];
  if (typeof requestId === 'string') return `/app/requests/${requestId}`;

  const workOrderId = notification.payload['workOrderId'];
  if (typeof workOrderId === 'string') return `/app/work-orders/${workOrderId}`;

  return null;
}

export interface NotificationItemProps {
  notification: NotificationSummary;
  /** Called when the row is opened — the caller marks it read. */
  onOpen?: (notification: NotificationSummary) => void;
  /** Display the timestamp as a full date instead of "5 minutes ago". */
  className?: string;
}

export function NotificationItem({ notification, onOpen, className }: NotificationItemProps) {
  const { t, i18n } = useTranslation();
  const language: Language = i18n.language.startsWith('ar') ? 'ar' : 'en';
  // The contract's `type` is validated by the API, but a cached row written by an
  // older build could still name a type this bundle does not know: fall back to the
  // generic bell rather than render nothing.
  const Icon = ICONS[notification.type] ?? BellRing;
  const unread = notification.readAt === null;
  const href = notificationHref(notification);

  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'mt-1 size-2 shrink-0 rounded-full',
          unread ? 'bg-[var(--color-primary)]' : 'bg-transparent',
        )}
      />
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--color-ink-subtle)]" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className={cn('truncate text-sm', unread ? 'font-medium' : '')}>
          {t(`notifications.types.${notification.type}`)}
        </span>
        <span className="text-xs text-[var(--color-ink-subtle)]">
          {formatRelative(notification.createdAt, language)}
        </span>
      </span>
    </>
  );

  const shared = cn(
    'flex w-full items-start gap-3 rounded-md px-3 py-2 text-start transition-colors',
    'hover:bg-[var(--color-surface-raised)]',
    unread ? 'bg-[var(--color-primary-soft)]/40' : '',
    className,
  );

  if (href !== null) {
    return (
      <Link
        to={href}
        className={shared}
        onClick={() => onOpen?.(notification)}
        data-testid="notification-item"
      >
        {body}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className={shared}
      onClick={() => onOpen?.(notification)}
      data-testid="notification-item"
    >
      {body}
    </button>
  );
}
