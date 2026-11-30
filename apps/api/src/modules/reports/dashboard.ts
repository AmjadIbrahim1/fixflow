import { rowsOf, withTenant, type Database } from '@fixflow/db';
import { sql } from 'drizzle-orm';

import type { TenantCache } from '../../lib/tenant-cache.js';
import type { TenantScope } from '../../lib/tenant-scope.js';
import type { DashboardMetrics } from '@fixflow/contracts';

/**
 * The operations dashboard (P9-T1).
 *
 * One screen, one number per question: what is open, what is late, what is
 * critical, what has nobody on it, who is loaded, and is resolution getting faster
 * or slower. The plan's constraint — "single round-trip, no waterfalls" — is taken
 * literally: everything below is **one** SQL statement with CTEs, so the six
 * numbers cannot describe six different instants of a busy tenant.
 *
 * Four decisions deserve their reasons:
 *
 *  1. **Overdue means "a promise is past its effective target", not "the queue
 *     scanner's cursor is due".** The response promise counts even while the
 *     resolution target is still ahead, and a paused clock is never late (edge
 *     Q56): both due dates are compared after adding the time spent paused.
 *  2. **Resolution trend reads the timeline, not `resolved_at`.** That column
 *     describes the *current* state — closing a request clears it on purpose — so
 *     a trend built from it would silently drop every ticket closed after
 *     resolution. `activity_events` is append-only and keeps the fact.
 *  3. **The day bucket is the organization's timezone** (R8). A Cairo tenant's
 *     "today" is not UTC's, and a trend whose days shift at 22:00 local is a chart
 *     that argues with the calendar.
 *  4. **Only live work matters for load.** `completed` and `cancelled` orders do
 *     not occupy a technician, and a soft-deleted row is history.
 *
 * Tenant isolation is enforced twice: the explicit `tenant_id` predicate on every
 * CTE, and row-level security on the transaction the query runs in.
 */
export interface DashboardServiceOptions {
  db: Database;
  /** Serves one computed snapshot for a minute and invalidates on writes. */
  cache?: TenantCache;
  /** Injected so a test can pin the clock; production reads the wall clock. */
  now?: () => Date;
}

/** What the one statement returns, in the driver's own naming. */
interface DashboardRow {
  open_by_status: Record<string, number> | null;
  overdue: number;
  critical_open: number;
  unassigned: number;
  workload: Array<{ member_id: string; name: string; open_orders: number }> | null;
  trend: Array<{ day: string; count: number }> | null;
  last7: number;
  last30: number;
}

export class DashboardService {
  private readonly db: Database;
  private readonly cache: TenantCache | undefined;
  private readonly now: () => Date;

  constructor(options: DashboardServiceOptions) {
    this.db = options.db;
    this.cache = options.cache;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * The tenant's dashboard.
   *
   * The cache wraps the whole computation, not each aggregate: a half-cached
   * dashboard is a dashboard whose numbers disagree with each other.
   */
  async get(scope: TenantScope): Promise<DashboardMetrics> {
    const compute = (): Promise<DashboardMetrics> => this.compute(scope.tenantId);

    return this.cache === undefined
      ? compute()
      : this.cache.remember(scope.tenantId, 'dashboard', compute);
  }

  private async compute(tenantId: string): Promise<DashboardMetrics> {
    const now = this.now();
    const since7 = new Date(now.getTime() - 7 * 86_400_000);
    const since30 = new Date(now.getTime() - 30 * 86_400_000);

    return withTenant(this.db, tenantId, async (tx) => {
      const result = await tx.execute(sql`
        with open_counts as (
          select status, count(*)::int as count
            from maintenance_requests
           where tenant_id = ${tenantId}
             and deleted_at is null
             and status in ('pending', 'assigned', 'in_progress', 'waiting_parts')
           group by status
        ),
        overdue as (
          select count(*)::int as count
            from sla_instances si
            join maintenance_requests r
              on r.id = si.request_id and r.tenant_id = si.tenant_id
           where si.tenant_id = ${tenantId}
             and si.completed_at is null
             and r.deleted_at is null
             and r.status not in ('rejected', 'cancelled')
             and (
               (si.response_met_at is null
                and si.response_due_at
                    + coalesce(si.paused_total_seconds, 0) * interval '1 second'
                    + coalesce(
                        extract(epoch from (${now}::timestamptz - si.paused_at)) * interval '1 second',
                        interval '0'
                      )
                    <= ${now})
               or
               (si.resolution_due_at
                + coalesce(si.paused_total_seconds, 0) * interval '1 second'
                + coalesce(
                    extract(epoch from (${now}::timestamptz - si.paused_at)) * interval '1 second',
                    interval '0'
                  )
                <= ${now})
             )
        ),
        critical_open as (
          select count(*)::int as count
            from maintenance_requests
           where tenant_id = ${tenantId}
             and deleted_at is null
             and priority = 'critical'
             and status in ('pending', 'assigned', 'in_progress', 'waiting_parts')
        ),
        unassigned as (
          select count(*)::int as count
            from work_orders w
           where w.tenant_id = ${tenantId}
             and w.deleted_at is null
             and w.status in ('assigned', 'in_progress', 'waiting_parts')
             and not exists (
               select 1
                 from work_order_assignments a
                where a.tenant_id = w.tenant_id
                  and a.work_order_id = w.id
                  and a.unassigned_at is null
             )
        ),
        workload as (
          select coalesce(
                   json_agg(row_to_json(wl) order by wl.open_orders desc, wl.name),
                   '[]'::json
                 ) as rows
            from (
              select a.member_id, u.name, count(*)::int as open_orders
                from work_order_assignments a
                join work_orders w
                  on w.id = a.work_order_id and w.tenant_id = a.tenant_id
                join organization_members m
                  on m.id = a.member_id and m.tenant_id = a.tenant_id
                join users u on u.id = m.user_id
               where a.tenant_id = ${tenantId}
                 and a.unassigned_at is null
                 and w.deleted_at is null
                 and w.status in ('assigned', 'in_progress', 'waiting_parts')
               group by a.member_id, u.name
            ) wl
        ),
        resolved_events as (
          select e.request_id, e.created_at
            from activity_events e
           where e.tenant_id = ${tenantId}
             and e.type = 'status_changed'
             and e.data->>'to' = 'resolved'
             and e.created_at >= ${since30}
        ),
        trend as (
          select coalesce(
                   json_agg(row_to_json(p) order by p.day),
                   '[]'::json
                 ) as rows
            from (
              select to_char(d.day, 'YYYY-MM-DD') as day,
                     coalesce(c.count, 0)::int as count
                from (
                  select generate_series(
                           date_trunc('day', (${now}::timestamptz at time zone o.timezone)) - interval '29 days',
                           date_trunc('day', (${now}::timestamptz at time zone o.timezone)),
                           interval '1 day'
                         ) as day
                    from organizations o
                   where o.id = ${tenantId}
                ) d
                left join (
                  select date_trunc('day', re.created_at at time zone o.timezone) as day,
                         count(distinct re.request_id)::int as count
                    from resolved_events re
                    join organizations o on o.id = ${tenantId}
                   group by 1
                ) c on c.day = d.day
            ) p
        )
        select
          coalesce((select json_object_agg(status, count) from open_counts), '{}'::json) as open_by_status,
          coalesce((select count from overdue), 0)::int as overdue,
          coalesce((select count from critical_open), 0)::int as critical_open,
          coalesce((select count from unassigned), 0)::int as unassigned,
          coalesce((select rows from workload), '[]'::json) as workload,
          coalesce((select rows from trend), '[]'::json) as trend,
          coalesce(
            (select count(distinct re.request_id) from resolved_events re where re.created_at >= ${since7}),
            0
          )::int as last7,
          coalesce((select count(distinct re.request_id) from resolved_events re), 0)::int as last30
      `);

      const row = rowsOf<DashboardRow>(result)[0];
      if (row === undefined) throw new Error('dashboard: the aggregate returned no row');

      const counts = row.open_by_status ?? {};
      const openByStatus = {
        pending: counts['pending'] ?? 0,
        assigned: counts['assigned'] ?? 0,
        in_progress: counts['in_progress'] ?? 0,
        waiting_parts: counts['waiting_parts'] ?? 0,
      };

      return {
        // The computation time, not the read time: a cached copy keeps saying when
        // the numbers were true, which is the honest thing for a snapshot to say.
        generatedAt: now.toISOString(),
        openByStatus,
        openTotal:
          openByStatus.pending +
          openByStatus.assigned +
          openByStatus.in_progress +
          openByStatus.waiting_parts,
        overdueSla: row.overdue,
        criticalOpen: row.critical_open,
        unassignedWorkOrders: row.unassigned,
        workload: (row.workload ?? []).map((entry) => ({
          memberId: entry.member_id,
          name: entry.name,
          openOrders: entry.open_orders,
        })),
        resolutionTrend: (row.trend ?? []).map((point) => ({
          date: point.day,
          count: point.count,
        })),
        resolvedLast7Days: row.last7,
        resolvedLast30Days: row.last30,
      };
    });
  }
}
