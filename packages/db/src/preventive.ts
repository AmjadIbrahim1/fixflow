import {
  isScheduleDue,
  missedCycles,
  nextSlotAfter,
  preventiveIntervalMs,
  resumeFromCompletion,
} from '@fixflow/shared';
import { and, eq, sql } from 'drizzle-orm';

import { listActiveTenantIds } from './cleanup.js';
import { notifyMembers } from './notifications.js';
import { membersWithPermission } from './recipients.js';
import { nextRequestCode } from './request-code.js';
import { rowsOf } from './rows.js';
import { activityEvents, maintenanceRequests, workOrders } from './schema/index.js';
import { preventiveRuns, preventiveSchedules } from './schema/preventive.js';
import { withTenant } from './tenant.js';

import type { Database, Transaction } from './tenant.js';

/**
 * The preventive maintenance sweep (P10-T5).
 *
 * Lives in `packages/db` for the same reason the SLA scan does: the worker must
 * not import `apps/api`, and the API's own tests want to call the same function
 * with a fixed clock. One implementation, two callers.
 *
 * The rules are the phase's two edge cases, and each is a decision:
 *
 *  1. **Q86 — one generation after downtime, not a replay.** A due schedule
 *     generates the slot that was due and jumps `next_run_at` to the first slot
 *     *strictly after now* (`nextSlotAfter`). Five missed weeks produce one job,
 *     and the log says how many were missed. The alternative — generating every
 *     missed cycle — is how a compound returns from a holiday to two hundred work
 *     orders nobody scheduled.
 *  2. **Q87 — an open job blocks, it does not skip or duplicate.** If the newest
 *     run's work order is still `assigned` / `in_progress` / `waiting_parts`, no
 *     second one is created **and `next_run_at` is not advanced**: the schedule
 *     keeps asking, and the dispatchers are told once per cycle (the notification
 *     key is `(type, schedule, cycle)`). Silently skipping would hide a schedule
 *     that stopped working; duplicating would hide it behind noise.
 *
 * Concurrency is settled by `for update skip locked` on the schedule row: two
 * workers cannot generate the same cycle, and a second one does not wait for the
 * first — it moves on and finds nothing due. The unique index on
 * `(tenant, schedule, cycle_due_at)` makes the same promise again at the database,
 * for the paths that do not take the lock.
 */
export interface PreventiveScanReport {
  tenants: number;
  resumed: number;
  due: number;
  generated: number;
  blocked: number;
}

export interface TenantPreventiveOutcome {
  /** `from_completion` schedules that received a next slot after a completion. */
  resumed: number;
  /** Schedules whose slot was due this pass. */
  due: number;
  generated: number;
  blocked: number;
}

export interface PreventiveScanOptions {
  /** Tenant-scoped connection: every read and write runs inside `withTenant`. */
  db: Database;
  /**
   * A connection that can see every tenant, used for discovery only.
   *
   * On a managed Postgres this needs `BYPASSRLS` (P13-T4): `organizations` is
   * `FORCE ROW LEVEL SECURITY`, so a context-free read from a non-bypassing role
   * returns nothing. The local container's owner is a superuser, which is exactly
   * how that can look correct here and return an empty list in production — the
   * same caveat §24.6 records for the purge.
   */
  ownerDb: Database;
  now?: Date;
  /** Reports a tenant whose scan failed; the sweep continues with the rest. */
  onError?: (tenantId: string, error: unknown) => void;
}

/** One pass over every active tenant. */
export async function runPreventiveScan(
  options: PreventiveScanOptions,
): Promise<PreventiveScanReport> {
  const now = options.now ?? new Date();
  const tenantIds = await listActiveTenantIds(options.ownerDb);
  const report: PreventiveScanReport = {
    tenants: tenantIds.length,
    resumed: 0,
    due: 0,
    generated: 0,
    blocked: 0,
  };

  for (const tenantId of tenantIds) {
    // One tenant's failure (a bad schedule, a duplicate cycle, a constraint)
    // must not stop the sweep for every later tenant or the lifecycle phases the
    // worker runs after this scan.
    try {
      const outcome = await withTenant(options.db, tenantId, (tx) =>
        scanTenantPreventive(tx, tenantId, now),
      );

      report.resumed += outcome.resumed;
      report.due += outcome.due;
      report.generated += outcome.generated;
      report.blocked += outcome.blocked;
    } catch (error) {
      // The transaction rolled back; the next pass retries this tenant. Report
      // it rather than hiding a tenant that has stopped generating work.
      options.onError?.(tenantId, error);
    }
  }

  return report;
}

/**
 * One tenant's pass: resume the waiting schedules, then generate what is due.
 *
 * Returns counts rather than logging: the caller decides what is worth a line, and
 * a zero-everything pass (the common one) should be silent.
 */
export async function scanTenantPreventive(
  tx: Transaction,
  tenantId: string,
  now: Date,
): Promise<TenantPreventiveOutcome> {
  const resumed = await resumeFromCompletions(tx, tenantId, now);

  // Every schedule whose slot has arrived, locked so a second worker skips it
  // rather than waiting for this transaction to commit.
  const due = await tx
    .select({
      id: preventiveSchedules.id,
      title: preventiveSchedules.title,
      description: preventiveSchedules.description,
      propertyId: preventiveSchedules.propertyId,
      unitId: preventiveSchedules.unitId,
      assetId: preventiveSchedules.assetId,
      categoryId: preventiveSchedules.categoryId,
      mode: preventiveSchedules.mode,
      intervalDays: preventiveSchedules.intervalDays,
      nextRunAt: preventiveSchedules.nextRunAt,
      createdByMemberId: preventiveSchedules.createdByMemberId,
    })
    .from(preventiveSchedules)
    .where(
      and(
        eq(preventiveSchedules.tenantId, tenantId),
        eq(preventiveSchedules.isActive, true),
        sql`${preventiveSchedules.deletedAt} is null`,
        sql`${preventiveSchedules.nextRunAt} is not null`,
        sql`${preventiveSchedules.nextRunAt} <= ${now}`,
      ),
    )
    .orderBy(preventiveSchedules.nextRunAt)
    .for('update', { skipLocked: true });

  let generated = 0;
  let blocked = 0;

  for (const schedule of due) {
    const cycleDueAt = schedule.nextRunAt;
    if (cycleDueAt === null) continue;

    const previous = await findOpenRun(tx, tenantId, schedule.id);

    if (previous !== null) {
      const recipients = await membersWithPermission(tx, tenantId, 'request.view_all');
      await notifyMembers(tx, {
        tenantId,
        recipientMemberIds: recipients,
        type: 'preventive_blocked',
        requestId: previous.requestId,
        /**
         * Ids and the slot only. The interface composes the sentence from the
         * schedule's own title, which it already has (edge Q78).
         */
        payload: {
          scheduleId: schedule.id,
          requestId: previous.requestId,
          workOrderId: previous.workOrderId,
        },
        // One notification per schedule per cycle, however many scans race.
        entityId: schedule.id,
        version: cycleDueAt.toISOString(),
      });
      blocked += 1;
      continue;
    }

    if (await generateCycle(tx, tenantId, schedule, cycleDueAt, now)) generated += 1;
  }

  return { resumed, due: due.length, generated, blocked };
}

/**
 * Gives `from_completion` schedules their next slot once their run has finished.
 *
 * The completion is read from the request itself — `resolved_at`, else
 * `closed_at`. A rejected or cancelled request has neither, so the schedule stays
 * waiting: work that nobody did is not a cycle, and resuming from it would put the
 * next job on a date that never happened. (The dispatcher can restart the
 * schedule by editing it, which is the honest escape.)
 */
async function resumeFromCompletions(
  tx: Transaction,
  tenantId: string,
  now: Date,
): Promise<number> {
  const waiting = await tx.execute(sql`
    select s.id,
           s.interval_days,
           coalesce(r.resolved_at, r.closed_at) as completed_at
      from preventive_schedules s
      join lateral (
        select pr.request_id
          from preventive_runs pr
         where pr.tenant_id = s.tenant_id
           and pr.schedule_id = s.id
         order by pr.cycle_due_at desc
         limit 1
      ) last_run on true
      join maintenance_requests r
        on r.id = last_run.request_id and r.tenant_id = s.tenant_id
     where s.tenant_id = ${tenantId}
       and s.mode = 'from_completion'
       and s.is_active = true
       and s.deleted_at is null
       and s.next_run_at is null
       and coalesce(r.resolved_at, r.closed_at) is not null
  `);

  const rows = rowsOf<{ id: string; interval_days: number; completed_at: Date }>(waiting);

  for (const row of rows) {
    const next = resumeFromCompletion(new Date(row.completed_at), row.interval_days);
    await tx
      .update(preventiveSchedules)
      .set({ nextRunAt: next, version: sql`${preventiveSchedules.version} + 1`, updatedAt: now })
      .where(
        and(
          eq(preventiveSchedules.tenantId, tenantId),
          eq(preventiveSchedules.id, row.id),
          sql`${preventiveSchedules.nextRunAt} is null`,
        ),
      );
  }

  return rows.length;
}

/**
 * The newest run of this schedule whose work order is still open, if any.
 *
 * Only runs older than the slot being generated count: the row for *this* cycle
 * cannot exist yet, and asking without that predicate would let a retried pass
 * see its own output.
 */
async function findOpenRun(
  tx: Transaction,
  tenantId: string,
  scheduleId: string,
): Promise<{ requestId: string; workOrderId: string } | null> {
  const result = await tx.execute(sql`
    select pr.request_id, pr.work_order_id
      from preventive_runs pr
      join work_orders wo
        on wo.id = pr.work_order_id and wo.tenant_id = pr.tenant_id
     where pr.tenant_id = ${tenantId}
       and pr.schedule_id = ${scheduleId}
       and wo.deleted_at is null
       and wo.status in ('assigned', 'in_progress', 'waiting_parts')
     order by pr.cycle_due_at desc
     limit 1
  `);

  const [row] = rowsOf<{ request_id: string; work_order_id: string }>(result);
  return row === undefined ? null : { requestId: row.request_id, workOrderId: row.work_order_id };
}

/** The schedule's own columns, as the generator needs them. */
interface DueSchedule {
  id: string;
  title: string;
  description: string;
  propertyId: string;
  unitId: string | null;
  assetId: string | null;
  categoryId: string | null;
  mode: string;
  intervalDays: number;
  nextRunAt: Date | null;
  createdByMemberId: string;
}

/**
 * Files the request, splits off the work order, records the run, and moves the
 * schedule on — in the caller's transaction, so a crash between any two of those
 * steps loses the whole cycle rather than leaving a request nobody can trace.
 *
 * The generated request deliberately gets **no SLA clock**: a preventive job is
 * scheduled work, not a promise made to a resident, and starting a clock would
 * make the escalation engine chase the schedule's own choice. That is a decision,
 * not an omission — P7's response target exists for reports from people.
 */
async function generateCycle(
  tx: Transaction,
  tenantId: string,
  schedule: DueSchedule,
  cycleDueAt: Date,
  now: Date,
): Promise<boolean> {
  // A cycle that already has a run is done: advance the schedule past it rather
  // than inserting a request that the unique index would reject. This is the
  // idempotent half; the database index remains the backstop for a true race.
  const [existingRun] = await tx
    .select({ id: preventiveRuns.id })
    .from(preventiveRuns)
    .where(
      and(
        eq(preventiveRuns.tenantId, tenantId),
        eq(preventiveRuns.scheduleId, schedule.id),
        eq(preventiveRuns.cycleDueAt, cycleDueAt),
      ),
    )
    .limit(1);

  if (existingRun !== undefined) {
    const nextRunAt =
      schedule.mode === 'from_completion'
        ? null
        : nextSlotAfter(cycleDueAt, schedule.intervalDays, now);
    await tx
      .update(preventiveSchedules)
      .set({ nextRunAt, version: sql`${preventiveSchedules.version} + 1`, updatedAt: now })
      .where(
        and(eq(preventiveSchedules.tenantId, tenantId), eq(preventiveSchedules.id, schedule.id)),
      );
    return false;
  }

  const priority = await categoryPriority(tx, tenantId, schedule.categoryId);
  const code = await nextRequestCode(tx, tenantId);

  const [request] = await tx
    .insert(maintenanceRequests)
    .values({
      tenantId,
      code,
      propertyId: schedule.propertyId,
      ...(schedule.unitId === null ? {} : { unitId: schedule.unitId }),
      ...(schedule.assetId === null ? {} : { assetId: schedule.assetId }),
      ...(schedule.categoryId === null ? {} : { categoryId: schedule.categoryId }),
      requesterMemberId: schedule.createdByMemberId,
      title: schedule.title,
      description: schedule.description,
      ...(priority === null ? {} : { priority }),
      // The planner files it, so the queue can tell a scheduled job from a report.
      source: 'staff',
    })
    .returning({ id: maintenanceRequests.id });

  if (request === undefined) throw new Error('generateCycle: request insert returned no row');

  const [order] = await tx
    .insert(workOrders)
    .values({ tenantId, requestId: request.id, title: schedule.title })
    .returning({ id: workOrders.id });

  if (order === undefined) throw new Error('generateCycle: work order insert returned no row');

  await tx.insert(preventiveRuns).values({
    tenantId,
    scheduleId: schedule.id,
    requestId: request.id,
    workOrderId: order.id,
    cycleDueAt,
  });

  // The timeline says where this request came from, and — after a long outage —
  // how many cycles were skipped to get here.
  const skipped = missedCycles(cycleDueAt, schedule.intervalDays, now);
  await tx.insert(activityEvents).values({
    tenantId,
    requestId: request.id,
    type: 'preventive_generated',
    actorMemberId: schedule.createdByMemberId,
    data: {
      scheduleId: schedule.id,
      workOrderId: order.id,
      cycleDueAt: cycleDueAt.toISOString(),
      missedCycles: skipped,
    },
  });

  const nextRunAt =
    schedule.mode === 'from_completion'
      ? null
      : nextSlotAfter(cycleDueAt, schedule.intervalDays, now);

  await tx
    .update(preventiveSchedules)
    .set({
      nextRunAt,
      lastRunAt: now,
      version: sql`${preventiveSchedules.version} + 1`,
      updatedAt: now,
    })
    .where(
      and(eq(preventiveSchedules.tenantId, tenantId), eq(preventiveSchedules.id, schedule.id)),
    );

  return true;
}

/** The category's suggested priority (R4), or `null` when there is no category. */
async function categoryPriority(
  tx: Transaction,
  tenantId: string,
  categoryId: string | null,
): Promise<string | null> {
  if (categoryId === null) return null;

  const result = await tx.execute(sql`
    select default_priority
      from maintenance_categories
     where tenant_id = ${tenantId} and id = ${categoryId}
     limit 1
  `);

  const [row] = rowsOf<{ default_priority: string }>(result);
  return row?.default_priority ?? null;
}

/** Exported for the API, which shows "next due" without running anything. */
export function nextRunForNewSchedule(mode: string, intervalDays: number, now: Date): Date | null {
  return mode === 'from_completion'
    ? null
    : new Date(now.getTime() + preventiveIntervalMs(intervalDays));
}

/** Whether a slot is in the past, used by the API to refuse a backdated schedule. */
export function isPastSlot(slot: Date, now: Date): boolean {
  return isScheduleDue(slot, now);
}
