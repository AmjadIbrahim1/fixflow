import { useTranslation } from 'react-i18next';

import { DASHBOARD_OPEN_STATUSES } from './dashboard-api';

import type { DashboardOpenStatus, DashboardMetrics } from './dashboard-api';

import { statusLabel } from '@/components/domain/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

/**
 * The status token each open status is painted with.
 *
 * Read from the same vocabulary the badges use rather than a second palette: a
 * pending request must not be one colour in the queue and another on the dashboard.
 */
const STATUS_BAR: Record<DashboardOpenStatus, string> = {
  pending: 'bg-[var(--color-status-pending)]',
  assigned: 'bg-[var(--color-status-assigned)]',
  in_progress: 'bg-[var(--color-status-progress)]',
  waiting_parts: 'bg-[var(--color-warning)]',
};

/** Whole-percent share of the open total, or 0 when there is nothing open. */
export function shareOf(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((count / total) * 100);
}

export interface StatusDistributionProps {
  metrics: DashboardMetrics;
  language: 'ar' | 'en';
}

/**
 * Open work by status (P9-T2).
 *
 * A single stacked bar plus a labelled row per status, rather than a pie: the
 * comparison that matters is "which queue is biggest", and four arcs at similar
 * sizes are the hardest thing to compare by eye. Each row also carries its count and
 * share in text, so the bar is reinforcement rather than the only encoding.
 *
 * The rows come from `DASHBOARD_OPEN_STATUSES` — the same tuple the contract declares
 * — so a status added to the product appears here as a missing key at compile time
 * instead of silently vanishing from the chart.
 */
export function StatusDistribution({ metrics, language }: StatusDistributionProps) {
  const { t } = useTranslation();
  const total = metrics.openTotal;

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle>{t('dashboard.status.title')}</CardTitle>
        <p className="text-sm text-[var(--color-ink-muted)]">
          {t('dashboard.status.description', { count: total })}
        </p>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4">
        <div
          className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--color-surface-raised)]"
          aria-hidden="true"
        >
          {total > 0
            ? DASHBOARD_OPEN_STATUSES.map((status) => {
                const count = metrics.openByStatus[status];
                if (count === 0) return null;
                return (
                  <span
                    key={status}
                    className={cn('h-full', STATUS_BAR[status])}
                    style={{ width: `${(count / total) * 100}%` }}
                  />
                );
              })
            : null}
        </div>

        <ul className="flex flex-col gap-2">
          {DASHBOARD_OPEN_STATUSES.map((status) => {
            const count = metrics.openByStatus[status];
            return (
              <li
                key={status}
                data-testid={`status-${status}`}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span className="flex items-center gap-2 text-[var(--color-ink)]">
                  <span
                    aria-hidden="true"
                    className={cn('size-2 rounded-full', STATUS_BAR[status])}
                  />
                  {statusLabel(status, language)}
                </span>
                <span className="flex items-baseline gap-2">
                  <span className="numeric font-medium text-[var(--color-ink)]">{count}</span>
                  <span className="numeric w-10 text-end text-xs text-[var(--color-ink-subtle)]">
                    {shareOf(count, total)}%
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
