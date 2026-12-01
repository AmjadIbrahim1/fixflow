import { useTranslation } from 'react-i18next';

import type { DashboardWorkloadRow } from './dashboard-api';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';

export interface WorkloadListProps {
  rows: DashboardWorkloadRow[];
}

/**
 * Active load per technician (P9-T2).
 *
 * A bar per person, scaled to the busiest — the question is "who has too much", and
 * a shared scale is what makes that visible. The count is printed beside every bar,
 * so the bar is reinforcement and not the only encoding, and the bar itself is
 * `aria-hidden` to keep a screen reader from reading a width.
 *
 * Only people with at least one open order arrive from the API, so an empty list
 * means "nobody is holding work" rather than "nobody works here" — which is why the
 * empty state says that, instead of showing a table with no rows.
 */
export function WorkloadList({ rows }: WorkloadListProps) {
  const { t } = useTranslation();
  const max = rows.reduce((highest, row) => Math.max(highest, row.openOrders), 0);

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle>{t('dashboard.workload.title')}</CardTitle>
        <p className="text-sm text-[var(--color-ink-muted)]">
          {t('dashboard.workload.description')}
        </p>
      </CardHeader>

      <CardContent className="flex-1">
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--color-ink-muted)]">
            {t('dashboard.workload.empty')}
          </p>
        ) : (
          <ul data-testid="workload-list" className="flex flex-col gap-3">
            {rows.map((row) => (
              <li key={row.memberId} className="flex items-center gap-3">
                <span
                  className="w-32 shrink-0 truncate text-sm text-[var(--color-ink)]"
                  title={row.name}
                  dir="auto"
                >
                  {row.name}
                </span>

                <span
                  aria-hidden="true"
                  className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--color-surface-raised)]"
                >
                  <span
                    className="block h-full rounded-full bg-[var(--color-primary)]"
                    style={{ width: max === 0 ? '0%' : `${(row.openOrders / max) * 100}%` }}
                  />
                </span>

                <span className="numeric w-6 text-end text-sm font-medium text-[var(--color-ink)]">
                  {row.openOrders}
                </span>
                <span className="sr-only">
                  {t('dashboard.workload.openOrders', { count: row.openOrders })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
