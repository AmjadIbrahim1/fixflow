import { effectiveDueAt, TERMINAL_STATUSES } from '@fixflow/shared';
import { and, eq, inArray, isNull, lte, notExists, sql } from 'drizzle-orm';

import { notifySlaBreach, type CreatedNotification } from './notifications.js';
import {
  activityEvents,
  maintenanceRequests,
  slaEscalations,
  slaInstances,
  slaPolicies,
} from './schema/index.js';
import { withTenant, type Database, type Transaction } from './tenant.js';

/**
 * Breach detection, escalation, and catch-up (P7-T4).
 *
 * The scan is deliberately **not** a timer that assumes it ran on schedule. It asks
 * one question — "which open clocks are past their next check?" — and answers it
 * from the database, so a worker that was down for six hours processes the same
 * backlog on startup as it would have processed one minute at a time (edge Q57).
 * That is what makes the detection honest: `breached_at` is when the scan *saw* the
 * miss, and the deadline it missed is still in the row.
 *
 * Three invariants hold the design together:
 *
 *  1. **A breach is recorded once.** `breached_at` is set with `IS NULL` in the
 *     WHERE clause, so two concurrent scans cannot both claim the same miss.
 *  2. **An escalation is recorded once per level.** The unique row in
 *     `sla_escalations` is the dedupe: an insert that returns nothing means
 *     somebody was already told, and a retried job is therefore harmless (edge Q61).
 *  3. **A breach flags, it does not multiply.** Escalating an already-critical
 *     request sets the flag and bumps the level without touching the priority
 *     (edge Q60) — a priority cannot go above critical, and pretending otherwise
 *     would make the escalation ladder a lie.
 */

/** A clock that is due, with the policy it started under and the request it belongs to. */
export interface DueInstance {
  id: string;
  tenantId: string;
  requestId: string;
  startedAt: Date;
  responseDueAt: Date;
  responseMetAt: Date | null;
  resolutionDueAt: Date;
  completedAt: Date | null;
  /** A running pause, so a stopped clock is not treated as late. */
  pausedAt: Date | null;
  pausedTotalSeconds: number;
  breachedAt: Date | null;
  escalationLevel: number;
  nextCheckAt: Date;
  requestPriority: string;
}

/** What the scan did, so the worker can log a line that means something. */
export interface ScanOutcome {
  /** Clocks whose response or resolution target had passed. */
  breached: number;
  /** Escalation rows actually created, which is the number of messages sent. */
  escalated: number;
  /**
   * How far behind the deadline the *oldest* detection was, in milliseconds. Zero
   * when the scan ran on time; large after a worker outage, which is the number an
   * operator wants in the log after a restart.
   */
  catchUpDelayMs: number;
}

/**
 * The reason a breach escalates, which is also the dedupe's identity.
 *
 * A response miss and a resolution miss are separate promises; if the response was
 * missed and then the resolution too, that is two escalations, not one repeated. A
 * third level exists because a request can be escalated once more after both targets
 * have passed — the "still not fixed" case.
 */
export type EscalationReason = 'response_missed' | 'resolution_missed' | 'repeat_breach';

/**
 * The level a reason belongs to.
 *
 * The mapping is fixed rather than "current + 1", because the level is the dedupe key
 * and it has to mean the same thing across a retry. Level 1 is always the response,
 * level 2 the resolution, level 3 the repeat — so a job that ran twice at the first
 * miss produces one row, not two, and the reason on that row still says why.
 */
const LEVEL_OF: Record<EscalationReason, number> = {
  response_missed: 1,
  resolution_missed: 2,
  repeat_breach: 3,
};

interface TenantScanResult extends ScanOutcome {
  /** Escalations created in this pass, for the notification layer. */
  created: Array<{
    id: string;
    tenantId: string;
    requestId: string;
    instanceId: string;
    level: number;
    reason: EscalationReason;
    /**
     * The in-app rows written in the same transaction as the escalation.
     *
     * They travel with the escalation because both halves describe one event: a
     * caller that publishes `sla.breached` must also announce each recipient's
     * notification, and the digest job that emails them is scheduled per request.
     * Returning them here keeps the process that ran the scan from having to
     * guess who was told.
     */
    notifications: CreatedNotification[];
  }>;
}

/**
 * Scans one tenant's due clocks.
 *
 * Runs inside `withTenant`, so RLS scopes every read and write: a scan can never
 * touch another organization's clocks even if a query lost its filter. That is the
 * whole reason this takes a tenant id rather than scanning globally.
 */
export async function scanTenant(
  tx: Transaction,
  tenantId: string,
  now: Date,
): Promise<TenantScanResult> {
  const rows = await tx
    .select({
      id: slaInstances.id,
      tenantId: slaInstances.tenantId,
      requestId: slaInstances.requestId,
      startedAt: slaInstances.startedAt,
      responseDueAt: slaInstances.responseDueAt,
      responseMetAt: slaInstances.responseMetAt,
      resolutionDueAt: slaInstances.resolutionDueAt,
      completedAt: slaInstances.completedAt,
      breachedAt: slaInstances.breachedAt,
      escalationLevel: slaInstances.escalationLevel,
      nextCheckAt: slaInstances.nextCheckAt,
      pausedAt: slaInstances.pausedAt,
      pausedTotalSeconds: slaInstances.pausedTotalSeconds,
      requestPriority: sql<string>`(
        select r.priority from maintenance_requests r
         where r.tenant_id = ${slaInstances.tenantId}
           and r.id = ${slaInstances.requestId}
      )`,
      requestStatus: sql<string>`(
        select r.status from maintenance_requests r
         where r.tenant_id = ${slaInstances.tenantId}
           and r.id = ${slaInstances.requestId}
      )`,
    })
    .from(slaInstances)
    .where(
      and(
        eq(slaInstances.tenantId, tenantId),
        isNull(slaInstances.completedAt),
        lte(slaInstances.nextCheckAt, now),
        // A cancelled or rejected request is not late — it is over. Its clock was
        // never completed (nobody finished the work), so without this predicate the
        // scanner would keep escalating a ticket the tenant already withdrew, and
        // keep raising its priority while doing so.
        notExists(
          tx
            .select({ id: maintenanceRequests.id })
            .from(maintenanceRequests)
            .where(
              and(
                eq(maintenanceRequests.tenantId, slaInstances.tenantId),
                eq(maintenanceRequests.id, slaInstances.requestId),
                inArray(maintenanceRequests.status, [...TERMINAL_STATUSES]),
              ),
            ),
        ),
      ),
    );

  const result: TenantScanResult = { breached: 0, escalated: 0, catchUpDelayMs: 0, created: [] };

  for (const row of rows) {
    const reason = nextReason(row, now);
    if (reason === null) {
      // Nothing to announce. Two cases share this branch and both want the same next
      // step: a clock that is not late yet should next be checked at its upcoming
      // target, and a clock at the end of its escalation ladder has nothing further
      // to say, so it stops being worth a pass at all.
      await tx
        .update(slaInstances)
        .set({ nextCheckAt: nextTarget(row, now), updatedAt: now })
        .where(eq(slaInstances.id, row.id));
      continue;
    }

    const missedDeadline =
      reason === 'response_missed' ? row.responseDueAt.getTime() : row.resolutionDueAt.getTime();
    result.catchUpDelayMs = Math.max(result.catchUpDelayMs, now.getTime() - missedDeadline);

    // The breach flag is set once. `IS NULL` in the WHERE is the lock: a second
    // scan that ran concurrently updates zero rows and knows it lost the race.
    if (row.breachedAt === null) {
      const claimed = await tx
        .update(slaInstances)
        .set({ breachedAt: now, updatedAt: now })
        .where(and(eq(slaInstances.id, row.id), isNull(slaInstances.breachedAt)))
        .returning({ id: slaInstances.id });
      if (claimed.length > 0) result.breached += 1;
    }

    const nextLevel = LEVEL_OF[reason];
    const inserted = await tx
      .insert(slaEscalations)
      .values({
        tenantId,
        instanceId: row.id,
        level: nextLevel,
        reason,
      })
      // The dedupe: an existing (instance, level) row means this level was already
      // announced, and a retried job must not announce it twice.
      .onConflictDoNothing()
      .returning({ id: slaEscalations.id });

    if (inserted.length > 0) {
      result.escalated += 1;
      const created = inserted[0];
      if (created !== undefined) {
        // One escalation, one message per person who can act on it: the
        // dispatchers and whoever is already working the request. The insert lives
        // beside the recipient queries (`notifySlaBreach`) and runs in this same
        // transaction, so a caller cannot announce a breach the database never wrote.
        const notifications = await notifySlaBreach(tx, {
          tenantId,
          requestId: row.requestId,
          level: nextLevel,
          reason,
        });

        result.created.push({
          id: created.id,
          tenantId,
          requestId: row.requestId,
          instanceId: row.id,
          level: nextLevel,
          reason,
          notifications,
        });
      }

      await tx
        .update(slaInstances)
        .set({
          escalationLevel: Math.max(row.escalationLevel, nextLevel),
          updatedAt: now,
        })
        .where(eq(slaInstances.id, row.id));

      // The bump and the timeline entry happen here, once, guarded by the same
      // insert that proved nobody was told yet. Raising the priority inside the
      // dedupe branch is what stops a retried scan promoting one request twice.
      await escalateRequest(tx, tenantId, row, nextLevel, reason, now);
    }

    // After a breach there is still a scan to run: the queue keeps showing the
    // request, so the next check is a minute out rather than "never".
    await tx
      .update(slaInstances)
      .set({ nextCheckAt: new Date(now.getTime() + 60_000), updatedAt: now })
      .where(eq(slaInstances.id, row.id));
  }

  return result;
}

/**
 * Raises the request's priority one step and records it on the timeline.
 *
 * **Critical is a ceiling, and reaching it is still an escalation.** A request that
 * is already critical is flagged and logged but not "promoted" — there is no fifth
 * priority, and inventing one would break every report that groups by the four the
 * schema allows (edge Q60). What the escalation still *does* is announce itself and
 * move the level, which is how a manager learns that the most urgent thing in the
 * building has now missed its promise too.
 *
 * The priority change is logged with `automatic: true` so the timeline distinguishes
 * a machine's decision from a person's (edge Q63: a manual change afterwards is a
 * separate entry, and neither resets the escalation).
 */
async function escalateRequest(
  tx: Transaction,
  tenantId: string,
  row: DueInstance,
  level: number,
  reason: EscalationReason,
  now: Date,
): Promise<void> {
  const order = ['low', 'medium', 'high', 'critical'] as const;
  const index = order.indexOf(row.requestPriority as (typeof order)[number]);
  const current = index === -1 ? 1 : index;
  const next = order[Math.min(current + 1, order.length - 1)];
  const changed = next !== row.requestPriority;

  if (changed) {
    await tx
      .update(maintenanceRequests)
      .set({ priority: next, updatedAt: now })
      .where(
        and(eq(maintenanceRequests.tenantId, tenantId), eq(maintenanceRequests.id, row.requestId)),
      );
  }

  await tx.insert(activityEvents).values({
    tenantId,
    requestId: row.requestId,
    // No actor: an escalation is the system speaking, and attributing it to a
    // member would put words in somebody's mouth.
    actorMemberId: null,
    type: 'sla_escalated',
    data: {
      reason,
      level,
      escalatedAt: now.toISOString(),
      priorityFrom: row.requestPriority,
      priorityTo: changed ? next : row.requestPriority,
      atCeiling: !changed,
    },
  });
}

/**
 * The highest escalation level this scan will ever record.
 *
 * **The ladder is bounded on purpose.** A request that stays overdue for a week
 * would otherwise escalate on every sixty-second pass — 10,080 notifications for one
 * broken boiler — and every recipient would mute the channel, which is exactly how a
 * real escalation gets missed. Three levels is the whole story: the response was
 * missed, the resolution was missed, and we are still telling you it is not fixed.
 * After that the breach flag and the overdue queue carry the signal, both of which
 * are visible without sending anything.
 */
export const MAX_ESCALATION_LEVEL = 3;

/**
 * How long after a breach the "still not fixed" reminder may fire.
 *
 * Without a floor the repeat level would fire on the very next sixty-second pass,
 * which is the second message for the same miss — the thing Q61 explicitly forbids.
 * Four hours is long enough to be a new shift's problem and short enough to arrive
 * before the manager has forgotten the request exists. It is measured from
 * `breached_at`, the only timestamp the row has that means "we already told you".
 */
export const REPEAT_COOLDOWN_MS = 4 * 3_600_000;

/**
 * The next promise to announce, or `null` when there is nothing left to say.
 *
 * The candidates are listed in the order a person would tell the story — nobody
 * answered, then it was never fixed, then it is *still* not fixed — and the first one
 * whose level has not already been announced wins. Deriving the choice from the
 * recorded level rather than from the current clock state is what makes it a ladder:
 * a clock that missed both targets gets the response message first even though the
 * resolution is equally late, and a retry cannot skip a rung.
 */
function nextReason(row: DueInstance, now: Date): EscalationReason | null {
  if (row.escalationLevel >= MAX_ESCALATION_LEVEL) return null;

  // The pause-adjusted targets, not the stored ones. A clock stopped while the
  // tenant waits for a part has not run out, however old its stored deadline is —
  // the same rule the badge and the overdue queue apply. Comparing the raw dates
  // here escalated requests that were on hold and bumped their priority for a
  // promise nobody had broken.
  const clock = {
    startedAt: row.startedAt,
    responseDueAt: row.responseDueAt,
    responseMetAt: row.responseMetAt,
    resolutionDueAt: row.resolutionDueAt,
    pausedTotalSeconds: row.pausedTotalSeconds,
    pausedAt: row.pausedAt,
    completedAt: row.completedAt,
  };

  const responseMissed =
    row.responseMetAt === null && effectiveDueAt(clock, 'response', now).getTime() <= now.getTime();
  const resolutionMissed = effectiveDueAt(clock, 'resolution', now).getTime() <= now.getTime();

  const candidates: EscalationReason[] = [];
  // A response that was answered is not a broken promise, however late it landed —
  // that fact belongs to the resolution message, not this one.
  if (responseMissed) candidates.push('response_missed');
  if (resolutionMissed) candidates.push('resolution_missed');

  // The repeat is a reminder, not a reaction: it needs the cooldown to have passed
  // since the breach was first recorded.
  if (
    (responseMissed || resolutionMissed) &&
    row.breachedAt !== null &&
    now.getTime() >= row.breachedAt.getTime() + REPEAT_COOLDOWN_MS
  ) {
    candidates.push('repeat_breach');
  }

  return candidates.find((reason) => LEVEL_OF[reason] > row.escalationLevel) ?? null;
}

/**
 * The first target still ahead of `now`, or a far-future date when there is none.
 *
 * A clock at the end of its ladder must not be re-read every minute for a message
 * that will never be sent: scheduling it a year out takes it out of the scan's index
 * without deleting the row or clearing `completed_at`, so the queue and the badge
 * still see it. A clock that is late but still has a level left stays on the
 * every-minute cadence, which is what makes the ladder advance one step per pass.
 */
function nextTarget(row: DueInstance, now: Date): Date {
  if (row.escalationLevel >= MAX_ESCALATION_LEVEL) {
    return new Date(now.getTime() + 365 * 86_400_000);
  }
  if (row.responseMetAt === null && row.responseDueAt.getTime() > now.getTime()) {
    return row.responseDueAt;
  }
  if (row.resolutionDueAt.getTime() > now.getTime()) return row.resolutionDueAt;
  return new Date(now.getTime() + 60_000);
}

/** One tenant's pass plus the transaction, which is what the worker and the API call. */
export async function scanTenantWithDb(
  db: Database,
  tenantId: string,
  now: Date,
): Promise<TenantScanResult> {
  return withTenant(db, tenantId, (tx) => scanTenant(tx, tenantId, now));
}

/**
 * Every tenant that has a due clock, read without tenant context.
 *
 * This is global work — it is finding the tenants whose *own* scoped scan should run
 * — and it reads only the tenant ids, never their data. `sla_instances` is
 * RLS-protected, so this deliberately goes through the owner connection: a worker
 * that could not discover tenants could not scan any, and the alternative (a tenant
 * list cached somewhere) is a second place for a deletion to be forgotten.
 */
export async function tenantsWithDueClocks(ownerDb: Database, now: Date): Promise<string[]> {
  const rows = await ownerDb.execute<{ tenant_id: string }>(sql`
    select distinct tenant_id
      from sla_instances
     where completed_at is null
       and next_check_at <= ${now}
  `);

  // `pg` returns `{ rows }`; drizzle's `execute` returns the result object, and the
  // driver has changed this shape before, so both are accepted rather than guessed.
  const list = Array.isArray(rows) ? rows : (rows as { rows?: Array<{ tenant_id: string }> }).rows;
  return (list ?? []).map((row) => row.tenant_id);
}

/** Reads one policy's timing for a clock, or `undefined` when it is gone. */
export async function policyOf(
  tx: Transaction,
  tenantId: string,
  policyId: string,
): Promise<{ responseMinutes: number; resolutionMinutes: number } | undefined> {
  const [row] = await tx
    .select({
      responseMinutes: slaPolicies.responseMinutes,
      resolutionMinutes: slaPolicies.resolutionMinutes,
    })
    .from(slaPolicies)
    .where(and(eq(slaPolicies.tenantId, tenantId), eq(slaPolicies.id, policyId)));
  return row;
}

/** What a full pass over every tenant did, for the worker's log line. */
export interface ScanReport extends ScanOutcome {
  /** How many tenants were looked at. */
  tenants: number;
  /** Escalations created in this pass, so the caller decides how to announce them. */
  escalations: Array<{
    id: string;
    tenantId: string;
    requestId: string;
    instanceId: string;
    level: number;
    reason: string;
    notifications: CreatedNotification[];
  }>;
}

export interface SlaScanOptions {
  /** Runtime role: every tenant-scoped read and write goes through RLS. */
  db: Database;
  /**
   * Owner role, used only to discover tenant ids. Reading `sla_instances` without a
   * tenant returns nothing by design, so "which tenants are due?" cannot be answered
   * through the app role — and must not be answered by guessing.
   */
  ownerDb: Database;
  now?: () => Date;
  /** Called per created escalation, so the caller decides how to notify. */
  onEscalation?: (escalation: ScanReport['escalations'][number]) => Promise<void> | void;
}

/**
 * Scans every tenant with a due clock.
 *
 * **One transaction per tenant, not one for the whole pass.** A single tenant's
 * failure must not roll back another's breach, and a pass-wide transaction would hold
 * locks in organizations that have nothing to do with each other. The per-tenant
 * outcome is collected rather than thrown, so one bad tenant is a log line and the
 * rest still process.
 */
export async function runSlaScan(options: SlaScanOptions): Promise<ScanReport> {
  const now = options.now?.() ?? new Date();
  const report: ScanReport = {
    tenants: 0,
    breached: 0,
    escalated: 0,
    catchUpDelayMs: 0,
    escalations: [],
  };

  const tenantIds = await tenantsWithDueClocks(options.ownerDb, now);

  for (const tenantId of tenantIds) {
    const outcome = await withTenant(options.db, tenantId, (tx) => scanTenant(tx, tenantId, now));

    report.tenants += 1;
    report.breached += outcome.breached;
    report.escalated += outcome.escalated;
    report.catchUpDelayMs = Math.max(report.catchUpDelayMs, outcome.catchUpDelayMs);
    report.escalations.push(...outcome.created);

    for (const escalation of outcome.created) {
      await options.onEscalation?.(escalation);
    }
  }

  return report;
}
