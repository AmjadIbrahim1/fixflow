import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import type { Priority } from '@/components/domain/status-badge';
import type { OverdueRow } from '@/features/sla/sla-api';

import { PriorityLabel } from '@/components/domain/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';
import { SlaBadge } from '@/features/sla/sla-badge';

export interface OverdueTableProps {
  /** Rows failure state, from the shared SLA queue hook. */
  query: {
    rows: OverdueRow[];
    isPending: boolean;
    isError: boolean;
    refetch: () => void;
  };
  language: 'ar' | 'en';
}

/**
 * The dashboard's service-level table (P9-T2).
 *
 * Shows the **five oldest** breaches and links to the queue for the rest. Not the
 * whole queue: `/app/sla` exists for that, it carries the filters and the paging, and
 * a dashboard that reproduced it would be a second screen with a second copy of the
 * same logic to drift.
 *
 * Its failure states are local to the card. `report.view` and `request.view_all` are
 * different grants, so a custom role can hold the first without the second; that
 * person still gets the numbers above and an honest line here, rather than a whole
 * page that failed because one panel was refused.
 */
const VISIBLE_LIMIT = 5;

export function OverdueTable({ query, language }: OverdueTableProps) {
  const { t } = useTranslation();
  const visible = query.rows.slice(0, VISIBLE_LIMIT);

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle>{t('dashboard.overdue.title')}</CardTitle>
          <p className="text-sm text-[var(--color-ink-muted)]">
            {t('dashboard.overdue.description')}
          </p>
        </div>

        <Button variant="ghost" size="sm" asChild>
          <Link to="/app/sla">{t('dashboard.overdue.openQueue')}</Link>
        </Button>
      </CardHeader>

      <CardContent>
        {query.isPending ? (
          <div className="space-y-2" aria-busy="true">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="h-9 animate-pulse rounded-md bg-[var(--color-surface-raised)]"
              />
            ))}
          </div>
        ) : query.isError ? (
          <div className="flex flex-col items-start gap-2 py-2">
            <p className="text-sm text-[var(--color-ink-muted)]">
              {t('dashboard.overdue.forbidden')}
            </p>
            <Button variant="secondary" size="sm" onClick={() => query.refetch()}>
              {t('state.retry')}
            </Button>
          </div>
        ) : visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--color-ink-muted)]">
            {t('dashboard.overdue.empty')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table data-testid="overdue-table" className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] text-start text-xs text-[var(--color-ink-muted)]">
                  <th className="px-2 py-2 text-start font-medium">{t('sla.overdue.code')}</th>
                  <th className="px-2 py-2 text-start font-medium">{t('sla.overdue.request')}</th>
                  <th className="px-2 py-2 text-start font-medium">{t('sla.overdue.priority')}</th>
                  <th className="px-2 py-2 text-start font-medium">{t('sla.overdue.sla')}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr
                    key={row.requestId}
                    // `content-visibility: auto` on a table row: a row scrolled past is
                    // not laid out or painted, which is what keeps a 5-row panel from
                    // paying for a full reflow on every poll tick.
                    style={{ contentVisibility: 'auto' }}
                    className="border-b border-[var(--color-border)] last:border-0"
                  >
                    <td className="px-2 py-2 font-mono text-xs" dir="auto">
                      <Link
                        to={`/app/requests/${row.requestId}`}
                        className="text-[var(--color-primary)] underline-offset-4 hover:underline"
                      >
                        {row.requestCode}
                      </Link>
                    </td>
                    <td className="px-2 py-2" dir="auto">
                      {row.requestTitle}
                    </td>
                    <td className="px-2 py-2">
                      <PriorityLabel
                        priority={row.requestPriority as Priority}
                        language={language}
                      />
                    </td>
                    <td className="px-2 py-2">
                      <SlaBadge badge={row.sla} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {query.rows.length > VISIBLE_LIMIT ? (
              <p className="pt-3 text-xs text-[var(--color-ink-subtle)]">
                {t('dashboard.overdue.more', { count: query.rows.length - VISIBLE_LIMIT })}
              </p>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The status badge column is intentionally absent.
 *
 * The queue's own table carries it because a dispatcher triages by status there. On a
 * dashboard the status of an already-broken clock changes nothing about the decision,
 * and the four columns above are already the width a phone can hold.
 */
