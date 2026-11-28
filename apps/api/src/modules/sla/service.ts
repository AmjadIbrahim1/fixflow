import { maintenanceRequests, slaInstances, slaPolicies, withTenant } from '@fixflow/db';
import {
  AppError,
  completeClock,
  computeDeadlines,
  markResponded,
  pauseClock,
  pausesClock,
  priorityMultiplier,
  resumeClock,
  slaState,
  type RequestPriority,
  type SlaPolicyTiming,
} from '@fixflow/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  CreateSlaPolicyRequest,
  SlaBadge,
  SlaPolicy,
  SlaPolicyDetailResponse,
  SlaPolicyListResponse,
  UpdateSlaPolicyRequest,
} from '@fixflow/contracts';
import type { SlaInstance, SlaPolicy as SlaPolicyRow, Database, Transaction } from '@fixflow/db';

/**
 * The SLA engine (P7-T3).
 *
 * Three rules shape this module:
 *
 *  1. **The clock is created once and never recomputed.** Editing a request's
 *     category or priority afterwards logs an event but leaves the targets alone
 *     (edge Q45/Q63). Moving the goalposts retroactively would make every past
 *     breach unexplainable, which is the one thing an SLA must never be.
 *  2. **Resolution is the only thing that satisfies the whole clock.** The response
 *     target is met by the first move to In Progress — assignment alone is not a
 *     response (edge Q59) — but the instance stays open until the request resolves.
 *  3. **A missing policy is not a failure.** A tenant with no policy has no SLA, and
 *     a request filed under those conditions has no badge. Inventing a default
 *     would attribute a promise to an organization that never made it.
 */

/** What happens when no policy is configured for a request. */
export const NO_POLICY = null;

interface PolicyRowForTiming {
  id: string;
  version: number;
  responseMinutes: number;
  resolutionMinutes: number;
  pauseStatuses: string[];
  criticalMultiplier: string;
  highMultiplier: string;
}

/**
 * `numeric` arrives from the driver as a string and must be a number before any
 * arithmetic. Doing it in one place keeps a `'0.50'` from becoming `'0.500.5'`
 * somewhere later.
 */
function timingOf(row: PolicyRowForTiming): SlaPolicyTiming {
  return {
    responseMinutes: row.responseMinutes,
    resolutionMinutes: row.resolutionMinutes,
    pauseStatuses: row.pauseStatuses,
    criticalMultiplier: Number(row.criticalMultiplier),
    highMultiplier: Number(row.highMultiplier),
  };
}

function toPolicyResponse(row: SlaPolicyRow): SlaPolicy {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    isActive: row.isActive,
    categoryId: row.categoryId,
    responseMinutes: row.responseMinutes,
    resolutionMinutes: row.resolutionMinutes,
    pauseStatuses: row.pauseStatuses,
    criticalMultiplier: Number(row.criticalMultiplier),
    highMultiplier: Number(row.highMultiplier),
    createdFromId: row.createdFromId,
    createdAt: row.createdAt.toISOString(),
  };
}

function badgeOf(instance: SlaInstance, policy: SlaPolicyTiming, now: Date): SlaBadge {
  return {
    state: computeBadgeState(instance, policy, now),
    policyVersion: instance.policyVersion,
    responseDueAt: instance.responseDueAt.toISOString(),
    responseMetAt: instance.responseMetAt?.toISOString() ?? null,
    resolutionDueAt: instance.resolutionDueAt.toISOString(),
    completedAt: instance.completedAt?.toISOString() ?? null,
    pausedAt: instance.pausedAt?.toISOString() ?? null,
    pausedTotalSeconds: instance.pausedTotalSeconds,
    breachedAt: instance.breachedAt?.toISOString() ?? null,
    escalationLevel: instance.escalationLevel,
    responseMissed:
      instance.responseMetAt === null && instance.responseDueAt.getTime() < now.getTime(),
  };
}

/**
 * Delegates to the pure function, which owns the thresholds — the badge and the
 * overdue queue can then never disagree about what "at risk" means.
 */
function computeBadgeState(
  instance: SlaInstance,
  policy: SlaPolicyTiming,
  now: Date,
): SlaBadge['state'] {
  return slaState({
    clock: {
      startedAt: instance.startedAt,
      responseDueAt: instance.responseDueAt,
      responseMetAt: instance.responseMetAt,
      resolutionDueAt: instance.resolutionDueAt,
      pausedTotalSeconds: instance.pausedTotalSeconds,
      pausedAt: instance.pausedAt,
      completedAt: instance.completedAt,
    },
    resolutionMinutes: policy.resolutionMinutes,
    now,
  });
}

/**
 * The policy that governs a new request: its category's if one exists, otherwise
 * the organization default.
 *
 * Category first is the point of having category policies at all — "electrical
 * faults get 30 minutes" has to win over a general 4-hour default, or the setting
 * is decorative.
 */
async function resolvePolicy(
  tx: Transaction,
  tenantId: string,
  categoryId: string | null,
): Promise<SlaPolicyRow | undefined> {
  if (categoryId !== null) {
    const [scoped] = await tx
      .select()
      .from(slaPolicies)
      .where(
        and(
          eq(slaPolicies.tenantId, tenantId),
          eq(slaPolicies.categoryId, categoryId),
          eq(slaPolicies.isActive, true),
        ),
      );
    if (scoped !== undefined) return scoped;
  }

  const [fallback] = await tx
    .select()
    .from(slaPolicies)
    .where(
      and(
        eq(slaPolicies.tenantId, tenantId),
        isNull(slaPolicies.categoryId),
        eq(slaPolicies.isActive, true),
      ),
    );
  return fallback;
}

/** What `startClock` needs about the request it is timing. */
export interface StartClockInput {
  requestId: string;
  categoryId: string | null;
  priority: RequestPriority;
  startedAt: Date;
}

/**
 * Starts the clock for a request, inside the caller's transaction.
 *
 * Returns the instance, or `null` when the tenant has no policy. Called from request
 * creation and from reopen; both need the same three steps (resolve, compute, insert)
 * and a second copy would be a second place for the multiplier rule to drift.
 */
export async function startClock(
  tx: Transaction,
  tenantId: string,
  input: StartClockInput,
): Promise<SlaInstance | null> {
  const policy = await resolvePolicy(tx, tenantId, input.categoryId);
  if (policy === undefined) return null;

  const timing = timingOf(policy);
  const multiplier = priorityMultiplier(input.priority, timing);
  const { responseDueAt, resolutionDueAt } = computeDeadlines(input.startedAt, timing, multiplier);

  const [instance] = await tx
    .insert(slaInstances)
    .values({
      tenantId,
      requestId: input.requestId,
      policyId: policy.id,
      policyVersion: policy.version,
      priorityMultiplier: multiplier.toFixed(2),
      startedAt: input.startedAt,
      responseDueAt,
      resolutionDueAt,
      // The scanner looks at `next_check_at`; the response target is the first
      // moment anything can be breached, so that is the first thing worth checking.
      nextCheckAt: responseDueAt,
    })
    .returning();

  if (!instance) throw new Error('startClock: insert returned no row');
  return instance;
}

/**
 * Applies a request status change to the clock.
 *
 * The mapping is the product decision, in one place:
 *
 *  - `in_progress` satisfies the response (first time only).
 *  - A status in the policy's `pauseStatuses` stops the clock.
 *  - Leaving a pausing status restarts it.
 *  - `resolved` / `closed` freeze it.
 *  - `rejected` / `cancelled` close it without a completion time: a request nobody
 *    ever worked should not appear as work that finished.
 */
export async function applyRequestStatus(
  tx: Transaction,
  tenantId: string,
  requestId: string,
  status: string,
  now: Date,
): Promise<SlaInstance | null> {
  const [current] = await tx
    .select()
    .from(slaInstances)
    .where(and(eq(slaInstances.tenantId, tenantId), eq(slaInstances.requestId, requestId)));

  if (current === undefined) return null;

  // The policy the clock started under, not whatever is active now (Q58).
  const [policy] = await tx
    .select()
    .from(slaPolicies)
    .where(and(eq(slaPolicies.tenantId, tenantId), eq(slaPolicies.id, current.policyId)));
  if (policy === undefined) return current;

  const timing = timingOf(policy);
  const clock = {
    startedAt: current.startedAt,
    responseDueAt: current.responseDueAt,
    responseMetAt: current.responseMetAt,
    resolutionDueAt: current.resolutionDueAt,
    pausedTotalSeconds: current.pausedTotalSeconds,
    pausedAt: current.pausedAt,
    completedAt: current.completedAt,
  };

  let next = clock;

  // Two independent facts, applied in order rather than as one four-way branch:
  //
  //  1. **Did somebody respond?** In Progress answers for the first time. A policy
  //     that pauses nothing still has a response target to meet.
  //  2. **Is the clock running?** A pausing status stops it, every other status
  //     restarts it. This is what makes "release from hold" work without naming it.
  if (status === 'in_progress') {
    next = markResponded(next, now);
  }

  if (pausesClock(status, timing)) {
    next = pauseClock(next, now);
  } else {
    next = resumeClock(next, now);
  }

  if (status === 'resolved' || status === 'closed') {
    next = completeClock(next, now);
  }

  // The scanner should look again when the next target could be missed. A completed
  // clock is never scanned again, so its check time is irrelevant.
  const nextCheckAt =
    next.completedAt !== null
      ? next.resolutionDueAt
      : next.responseMetAt === null
        ? next.responseDueAt
        : next.resolutionDueAt;

  const [updated] = await tx
    .update(slaInstances)
    .set({
      responseMetAt: next.responseMetAt,
      responseDueAt: next.responseDueAt,
      resolutionDueAt: next.resolutionDueAt,
      pausedAt: next.pausedAt,
      pausedTotalSeconds: next.pausedTotalSeconds,
      completedAt: next.completedAt,
      nextCheckAt,
      updatedAt: now,
    })
    .where(and(eq(slaInstances.tenantId, tenantId), eq(slaInstances.id, current.id)))
    .returning();

  return updated ?? current;
}

/**
 * Restarts the resolution clock when a closed request is reopened (Q64).
 *
 * The response result is left alone: it already happened. `reopenCount` on both the
 * request and the instance is what a report reads to separate "fixed once" from
 * "fixed after being sent back".
 */
export async function restartClockForReopen(
  tx: Transaction,
  tenantId: string,
  requestId: string,
  now: Date,
): Promise<SlaInstance | null> {
  const [current] = await tx
    .select()
    .from(slaInstances)
    .where(and(eq(slaInstances.tenantId, tenantId), eq(slaInstances.requestId, requestId)));
  if (current === undefined) return null;

  const [policy] = await tx
    .select()
    .from(slaPolicies)
    .where(and(eq(slaPolicies.tenantId, tenantId), eq(slaPolicies.id, current.policyId)));
  if (policy === undefined) return current;

  const timing = timingOf(policy);
  const multiplier = Number(current.priorityMultiplier);
  const { resolutionDueAt } = computeDeadlines(now, timing, multiplier);

  const [updated] = await tx
    .update(slaInstances)
    .set({
      resolutionDueAt,
      completedAt: null,
      pausedAt: null,
      pausedTotalSeconds: 0,
      reopenCount: current.reopenCount + 1,
      // A reopen gets a new resolution promise, so the scanner must watch it again.
      breachedAt: null,
      nextCheckAt: resolutionDueAt,
      updatedAt: now,
    })
    .where(and(eq(slaInstances.tenantId, tenantId), eq(slaInstances.id, current.id)))
    .returning();

  return updated ?? current;
}

/** Reads the badge for one request, or null when it has no clock. */
export async function badgeFor(
  tx: Transaction,
  tenantId: string,
  requestId: string,
  now: Date,
): Promise<SlaBadge | null> {
  const [row] = await tx
    .select({ instance: slaInstances, policy: slaPolicies })
    .from(slaInstances)
    .innerJoin(
      slaPolicies,
      and(
        eq(slaPolicies.tenantId, slaInstances.tenantId),
        eq(slaPolicies.id, slaInstances.policyId),
      ),
    )
    .where(and(eq(slaInstances.tenantId, tenantId), eq(slaInstances.requestId, requestId)));

  if (row === undefined) return null;
  return badgeOf(row.instance, timingOf(row.policy), now);
}

/** The public service: policy management plus the reads the UI needs. */
export interface SlaServiceOptions {
  db: Database;
}

export class SlaService {
  private readonly db: Database;

  constructor(options: SlaServiceOptions) {
    this.db = options.db;
  }

  /** Every policy row, newest chain version first — the settings page's list. */
  async listPolicies(scope: TenantScope): Promise<SlaPolicyListResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const rows = await tx
        .select()
        .from(slaPolicies)
        .where(eq(slaPolicies.tenantId, scope.tenantId))
        .orderBy(slaPolicies.name, sql`${slaPolicies.version} desc`);

      return { data: rows.map(toPolicyResponse) };
    });
  }

  async getPolicy(scope: TenantScope, policyId: string): Promise<SlaPolicyDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const [row] = await tx
        .select()
        .from(slaPolicies)
        .where(and(eq(slaPolicies.tenantId, scope.tenantId), eq(slaPolicies.id, policyId)));

      if (row === undefined) {
        throw new AppError('NOT_FOUND', 404, 'سياسة SLA غير موجودة.');
      }
      return { policy: toPolicyResponse(row) };
    });
  }

  /**
   * Creates a policy, or the first version of one.
   *
   * A second active policy for the same scope is refused by the database, but the
   * message a person sees has to say *which* scope, so it is checked here first.
   */
  async createPolicy(
    scope: TenantScope,
    input: CreateSlaPolicyRequest,
  ): Promise<SlaPolicyDetailResponse> {
    if (input.resolutionMinutes < input.responseMinutes) {
      throw new AppError('VALIDATION_ERROR', 422, 'هدف الحل يجب ألا يسبق هدف الاستجابة.', [
        {
          path: 'resolutionMinutes',
          message: 'the resolution target cannot be shorter than the response target',
        },
      ]);
    }

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const categoryId = input.categoryId ?? null;

      const existing = await tx
        .select({ id: slaPolicies.id })
        .from(slaPolicies)
        .where(
          and(
            eq(slaPolicies.tenantId, scope.tenantId),
            eq(slaPolicies.isActive, true),
            categoryId === null
              ? isNull(slaPolicies.categoryId)
              : eq(slaPolicies.categoryId, categoryId),
          ),
        );

      if (existing.length > 0) {
        throw new AppError('POLICY_EXISTS', 409, 'توجد سياسة نشطة لهذا النطاق بالفعل.', [
          { path: 'categoryId', message: 'an active policy already covers this scope' },
        ]);
      }

      const [row] = await tx
        .insert(slaPolicies)
        .values({
          tenantId: scope.tenantId,
          name: input.name,
          categoryId,
          responseMinutes: input.responseMinutes,
          resolutionMinutes: input.resolutionMinutes,
          ...(input.pauseStatuses !== undefined ? { pauseStatuses: input.pauseStatuses } : {}),
          ...(input.criticalMultiplier !== undefined
            ? { criticalMultiplier: input.criticalMultiplier.toFixed(2) }
            : {}),
          ...(input.highMultiplier !== undefined
            ? { highMultiplier: input.highMultiplier.toFixed(2) }
            : {}),
        })
        .returning();

      if (row === undefined) throw new Error('createPolicy: insert returned no row');
      return { policy: toPolicyResponse(row) };
    });
  }

  /**
   * Edits a policy by creating its next version and deactivating it (Q58).
   *
   * In one transaction, because the partial unique index allows exactly one active
   * row per scope: inserting before deactivating would collide, and deactivating
   * before inserting would leave a moment with no policy if the insert failed.
   */
  async updatePolicy(
    scope: TenantScope,
    policyId: string,
    input: UpdateSlaPolicyRequest,
  ): Promise<SlaPolicyDetailResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const [current] = await tx
        .select()
        .from(slaPolicies)
        .where(and(eq(slaPolicies.tenantId, scope.tenantId), eq(slaPolicies.id, policyId)));

      if (current === undefined) {
        throw new AppError('NOT_FOUND', 404, 'سياسة SLA غير موجودة.');
      }

      const responseMinutes = input.responseMinutes ?? current.responseMinutes;
      const resolutionMinutes = input.resolutionMinutes ?? current.resolutionMinutes;

      if (resolutionMinutes < responseMinutes) {
        throw new AppError('VALIDATION_ERROR', 422, 'هدف الحل يجب ألا يسبق هدف الاستجابة.', [
          {
            path: 'resolutionMinutes',
            message: 'the resolution target cannot be shorter than the response target',
          },
        ]);
      }

      // A superseded version cannot be edited: its instances already pinned those
      // numbers, and editing it in place would rewrite their history.
      if (!current.isActive) {
        throw new AppError('POLICY_SUPERSEDED', 409, 'لا يمكن تعديل نسخة غير نشطة.', [
          { path: 'policyId', message: 'this version has been superseded; edit the active one' },
        ]);
      }

      await tx
        .update(slaPolicies)
        .set({ isActive: false })
        .where(and(eq(slaPolicies.tenantId, scope.tenantId), eq(slaPolicies.id, policyId)));

      const [row] = await tx
        .insert(slaPolicies)
        .values({
          tenantId: scope.tenantId,
          name: current.name,
          categoryId: current.categoryId,
          version: current.version + 1,
          createdFromId: current.id,
          responseMinutes,
          resolutionMinutes,
          pauseStatuses: input.pauseStatuses ?? current.pauseStatuses,
          criticalMultiplier:
            input.criticalMultiplier !== undefined
              ? input.criticalMultiplier.toFixed(2)
              : current.criticalMultiplier,
          highMultiplier:
            input.highMultiplier !== undefined
              ? input.highMultiplier.toFixed(2)
              : current.highMultiplier,
        })
        .returning();

      if (row === undefined) throw new Error('updatePolicy: insert returned no row');
      return { policy: toPolicyResponse(row) };
    });
  }

  /**
   * What the overdue queue reads: open clocks, most overdue first.
   *
   * The predicate is "past its next check", which is the same column the scanner
   * uses, so the queue and the escalation pass cannot disagree about what is late.
   * A resident never reaches this — it needs `request.view_all`, checked at the
   * route.
   */
  async listOverdue(scope: TenantScope, now: Date): Promise<RequestSlaListResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const rows = await tx
        .select({
          requestId: slaInstances.requestId,
          requestCode: maintenanceRequests.code,
          requestTitle: maintenanceRequests.title,
          requestStatus: maintenanceRequests.status,
          requestPriority: maintenanceRequests.priority,
          instance: slaInstances,
          policy: slaPolicies,
        })
        .from(slaInstances)
        .innerJoin(
          maintenanceRequests,
          and(
            eq(maintenanceRequests.tenantId, slaInstances.tenantId),
            eq(maintenanceRequests.id, slaInstances.requestId),
          ),
        )
        .innerJoin(
          slaPolicies,
          and(
            eq(slaPolicies.tenantId, slaInstances.tenantId),
            eq(slaPolicies.id, slaInstances.policyId),
          ),
        )
        .where(
          and(
            eq(slaInstances.tenantId, scope.tenantId),
            isNull(slaInstances.completedAt),
            isNull(maintenanceRequests.deletedAt),
            sql`${slaInstances.nextCheckAt} <= ${now}`,
          ),
        )
        .orderBy(slaInstances.nextCheckAt);

      const data = rows.map((row) => ({
        requestId: row.requestId,
        requestCode: row.requestCode,
        requestTitle: row.requestTitle,
        requestStatus: row.requestStatus,
        requestPriority: row.requestPriority,
        sla: badgeOf(row.instance, timingOf(row.policy), now),
      }));

      return { data };
    });
  }
}

export interface RequestSlaRow {
  requestId: string;
  requestCode: string;
  requestTitle: string;
  requestStatus: string;
  requestPriority: string;
  sla: SlaBadge;
}

export interface RequestSlaListResponse {
  data: RequestSlaRow[];
}
