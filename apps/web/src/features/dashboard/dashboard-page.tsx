import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { KpiCard } from './kpi-card';
import { OverdueTable } from './overdue-table';
import { StatusDistribution } from './status-distribution';
import { TrendChart } from './trend-chart';
import { useDashboardMetrics, useDashboardOverdue } from './use-dashboard';
import { WorkloadList } from './workload-list';

import type { Language } from '@/lib/direction';

import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { isApiError } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

/**
 * The operations dashboard (P9-T2).
 *
 * Six numbers, three charts, and one short table — the first screen a dispatcher
 * opens, answering "what is happening right now" without a single click. Every figure
 * comes from `GET /organizations/:id/dashboard` (P9-T1), which computes the whole
 * snapshot in one statement; the only second request is the overdue queue, which is a
 * different grant and therefore can fail on its own.
 *
 * ## The states, and why each exists
 *
 *   - **loading** — a skeleton with the same grid as the loaded page, so nothing
 *     jumps when the answer arrives.
 *   - **403** — its own screen. A resident who types the URL is refused by the API,
 *     and "something went wrong" would suggest a bug where the truth is a permission.
 *   - **error** — retry, named, because a dashboard is the page people leave open and
 *     a transient 500 should not force a reload.
 *   - **empty** — the zeros stay on screen with one line explaining that nothing has
 *     been raised yet. Hiding them is indistinguishable from a broken page, and a
 *     dashboard with no numbers is exactly what a new tenant sees.
 *
 * ## Why no filter bar
 *
 * The queue owns filtering and paging. This screen is a summary of the whole tenant,
 * and a filter here would silently change six numbers while leaving the trend and the
 * workload on the unfiltered total — the two halves of one screen disagreeing. The
 * cards link into the filtered screens instead.
 */
export default function DashboardPage() {
  const { t, i18n } = useTranslation();
  const language: Language = i18n.language.startsWith('ar') ? 'ar' : 'en';
  const organizationId = useActiveOrganizationId();

  const metrics = useDashboardMetrics(organizationId);
  const overdue = useDashboardOverdue(organizationId);

  const title = t('nav.dashboard');

  if (metrics.isPending) {
    return (
      <Page title={title} description={t('dashboard.description')}>
        <DashboardSkeleton />
      </Page>
    );
  }

  if (metrics.isError) {
    // A refusal is a different screen from a failure: one is "you may not", the other
    // is "we could not". Both are dead ends here, but only the second is worth a retry.
    if (isApiError(metrics.error) && metrics.error.status === 403) {
      return (
        <Page title={title} description={t('dashboard.description')}>
          <Card className="p-8 text-center">
            <p className="text-sm font-medium text-[var(--color-ink)]">
              {t('dashboard.forbidden.title')}
            </p>
            <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
              {t('dashboard.forbidden.body')}
            </p>
            <Button variant="secondary" size="sm" className="mt-4" asChild>
              <Link to="/app/requests">{t('dashboard.forbidden.action')}</Link>
            </Button>
          </Card>
        </Page>
      );
    }

    return (
      <Page title={title} description={t('dashboard.description')}>
        <Card className="flex flex-col items-start gap-3 p-8">
          <p role="alert" className="text-sm text-[var(--color-danger)]">
            {t('state.error')}
          </p>
          <p className="text-sm text-[var(--color-ink-muted)]">{t('state.errorHint')}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              // `void`: the refetch promise is TanStack's, and the button has nothing
              // to do with its outcome — the query state re-renders the card either way.
              void metrics.refetch();
            }}
          >
            {t('state.retry')}
          </Button>
        </Card>
      </Page>
    );
  }

  const data = metrics.data;
  const isEmpty =
    data.openTotal === 0 &&
    data.resolvedLast30Days === 0 &&
    data.unassignedWorkOrders === 0 &&
    data.workload.length === 0;

  // The sparkline behind the 7-day card is the tail of the 30-day series, so it costs
  // nothing extra and describes the same window the number beside it counts.
  const trendTail = data.resolutionTrend.slice(-7).map((point) => point.count);

  return (
    <Page
      title={title}
      description={t('dashboard.description')}
      actions={
        <Button variant="secondary" size="sm" asChild>
          <Link to="/app/requests">{t('dashboard.openRequests')}</Link>
        </Button>
      }
    >
      {isEmpty ? (
        <p className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-4 py-3 text-sm text-[var(--color-ink-muted)]">
          {t('dashboard.empty')}
        </p>
      ) : null}

      {/* The six numbers. `lg:grid-cols-6` at the widest, two-up on a phone. */}
      <section
        aria-label={t('dashboard.kpiSection')}
        className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6"
      >
        <KpiCard
          testId="kpi-openTotal"
          label={t('dashboard.kpi.openTotal')}
          value={data.openTotal}
        />
        <KpiCard
          testId="kpi-overdue"
          label={t('dashboard.kpi.overdue')}
          value={data.overdueSla}
          hint={t('dashboard.kpi.overdueHint')}
          tone="danger"
        />
        <KpiCard
          testId="kpi-critical"
          label={t('dashboard.kpi.critical')}
          value={data.criticalOpen}
          tone="danger"
        />
        <KpiCard
          testId="kpi-unassigned"
          label={t('dashboard.kpi.unassigned')}
          value={data.unassignedWorkOrders}
        />
        <KpiCard
          testId="kpi-resolved7"
          label={t('dashboard.kpi.resolved7')}
          value={data.resolvedLast7Days}
          sparkline={trendTail}
        />
        <KpiCard
          testId="kpi-resolved30"
          label={t('dashboard.kpi.resolved30')}
          value={data.resolvedLast30Days}
        />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <StatusDistribution metrics={data} language={language} />
        <WorkloadList rows={data.workload} />
      </div>

      {/*
        The chart is skipped when the month has no resolutions: an axis of zeros with a
        flat line is not a trend, and drawing it invites the reading that something
        broke. The card above already says "0".
      */}
      {data.resolvedLast30Days > 0 ? (
        <TrendChart
          points={data.resolutionTrend}
          last7={data.resolvedLast7Days}
          last30={data.resolvedLast30Days}
          language={language}
        />
      ) : null}

      <OverdueTable
        query={{
          rows: overdue.rows,
          isPending: overdue.isPending,
          isError: overdue.isError,
          refetch: () => void overdue.refetch(),
        }}
        language={language}
      />

      <p className="text-end text-xs text-[var(--color-ink-subtle)]">
        {/* Says when the numbers were true, because a cached snapshot is not "now". */}
        {t('dashboard.generatedAt', { when: formatDateTime(data.generatedAt, language) })}
      </p>
    </Page>
  );
}

/**
 * The loading state.
 *
 * Same grid as the page, so the layout does not move when the payload lands. `aria-busy`
 * tells assistive technology that the hole is temporary rather than empty.
 */
function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div
            key={index}
            className="h-24 animate-pulse rounded-lg bg-[var(--color-surface-raised)]"
          />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="h-64 animate-pulse rounded-lg bg-[var(--color-surface-raised)]" />
        <div className="h-64 animate-pulse rounded-lg bg-[var(--color-surface-raised)]" />
      </div>
      <div className="h-48 animate-pulse rounded-lg bg-[var(--color-surface-raised)]" />
    </div>
  );
}
