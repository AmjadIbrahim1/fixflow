import {
  RESPONSE_TIMEOUT_MS,
  RESOLUTION_REMINDER_MS,
  evaluateResolutionFollowUp,
  evaluateWorkOrderReminder,
  notificationDedupeKey,
  reminderDayKey,
  type NotificationType,
  type RequestPriority,
} from '@fixflow/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';

import {
  activityEvents,
  maintenanceRequests,
  notifications,
  workOrderAssignments,
  workOrders,
} from './schema/index.js';

import type { Database, Transaction } from './tenant.js';

/**
 * The reminder and follow-up sweep (P8-T6).
 *
 * Two halves, split the way the SLA engine already splits:
 *
 *  - **Discovery** answers "which targets could be due?" from the owner role.
 *    Tenant tables are protected by row-level security, so a query with no tenant
 *    context correctly returns nothing; the tenant list therefore has to come
 *    from a role that owns the tables, and nothing but ids travels back.
 *  - **The action** runs per tenant inside `withTenant`, re-reads the row, and
 *    decides again against a fresh clock. A target discovered a minute ago may
 *    have been acknowledged since, so the decision is never carried across the
 *    queue.
 *
 * Why a queue hop at all instead of doing the work in the sweep: the action is a
 * mutation with retries and a dead-letter path, and the `reminders` queue already
 * has both. The sweep only decides *who to look at*, which is idempotent by
 * construction.
 *
 * Every write is guarded twice: the notification's unique key makes a repeated
 * pass a no-op, and the status guard on the auto-close makes a concurrent pass
 * impossible to double-apply.
 */

/** A nudge that was actually created, so the caller can publish it. */
export interface ReminderNotification {
  id: string;
  tenantId: string;
  recipientMemberId: string;
  type: NotificationType;
  requestId: string;
}

/** One thing worth looking at, discovered without tenant context. */
export interface ReminderTarget {
  tenantId: string;
  kind: 'work_order' | 'resolution';
  /** Present for `work_order`. */
  workOrderId: string | null;
  /** Present for `resolution`; also derivable for a work order, but not needed. */
  requestId: string | null;
}

interface IdRow {
  tenant_id: string;
  kind: string;
  work_order_id: string | null;
  request_id: string | null;
}

/** `pg` returns `{ rows }`; drizzle's `execute` has changed shape before. */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}

/**
 * Every target that could be due, across every tenant.
 *
 * Three independent questions, unioned in one round-trip: a work order nobody
 * acknowledged, a work order that stopped moving, and a request waiting on its
 * requester. The predicates are deliberately loose — the exact priority window is
 * applied later, per tenant, where the priority is readable through RLS. A
 * discovery query that tried to be exact would need the request row, which is the
 * one thing this role must not read.
 */
export async function findReminderTargets(ownerDb: Database, now: Date): Promise<ReminderTarget[]> {
  const earliestResponse = new Date(now.getTime() - RESPONSE_TIMEOUT_MS.critical);
  const staleBefore = new Date(now.getTime() - 24 * 60 * 60_000);
  const remindAfter = new Date(now.getTime() - RESOLUTION_REMINDER_MS);

  const result = await ownerDb.execute(sql`
    select wo.tenant_id,
           'work_order'::text as kind,
           wo.id as work_order_id,
           wo.request_id as request_id
      from work_orders wo
     where wo.status = 'assigned'
       and wo.deleted_at is null
       and exists (
         select 1
           from work_order_assignments a
          where a.work_order_id = wo.id
            and a.tenant_id = wo.tenant_id
            and a.unassigned_at is null
            and a.responded_at is null
            and a.assigned_at <= ${earliestResponse}
       )
    union
    select wo.tenant_id,
           'work_order'::text as kind,
           wo.id as work_order_id,
           wo.request_id as request_id
      from work_orders wo
     where wo.status = 'in_progress'
       and wo.deleted_at is null
       and wo.started_at is not null
       and wo.started_at <= ${staleBefore}
    union
    select r.tenant_id,
           'resolution'::text as kind,
           null as work_order_id,
           r.id as request_id
      from maintenance_requests r
     where r.status = 'resolved'
       and r.deleted_at is null
       and r.resolved_at is not null
       and r.resolved_at <= ${remindAfter}
  `);

  return rowsOf<IdRow>(result).map((row) => ({
    tenantId: row.tenant_id,
    kind: row.kind === 'resolution' ? 'resolution' : 'work_order',
    workOrderId: row.work_order_id,
    requestId: row.request_id,
  }));
}

/** Inserts one notification, returning it only when the row is new. */
async function insertNotification(
  tx: Transaction,
  input: {
    tenantId: string;
    recipientMemberId: string;
    type: NotificationType;
    requestId: string;
    payload: Record<string, string>;
    entityId: string;
    version: string;
  },
): Promise<ReminderNotification | null> {
  const [inserted] = await tx
    .insert(notifications)
    .values({
      tenantId: input.tenantId,
      recipientMemberId: input.recipientMemberId,
      type: input.type,
      requestId: input.requestId,
      payload: input.payload,
      dedupeKey: notificationDedupeKey({
        type: input.type,
        entityId: input.entityId,
        version: input.version,
      }),
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });

  if (inserted === undefined) return null;

  return {
    id: inserted.id,
    tenantId: input.tenantId,
    recipientMemberId: input.recipientMemberId,
    type: input.type,
    requestId: input.requestId,
  };
}

/**
 * The members who may hand work to somebody, which is who a failed nudge is for.
 *
 * Read through SQL rather than three joins in the query builder because the rule
 * is "deny wins": a member is a dispatcher when at least one of their roles
 * allows `request.assign` **and** none denies it. That is the same precedence the
 * permission evaluator applies at request time (edge Q19), and stating it once in
 * `having` is clearer than re-deriving it in TypeScript.
 */
async function dispatcherMemberIds(tx: Transaction, tenantId: string): Promise<string[]> {
  const result = await tx.execute(sql`
    select m.id as member_id
      from organization_members m
      join member_roles mr
        on mr.member_id = m.id and mr.tenant_id = m.tenant_id
      join roles ro
        on ro.id = mr.role_id and ro.tenant_id = m.tenant_id and ro.is_disabled = false
      join role_permissions rp
        on rp.role_id = ro.id
       and rp.tenant_id = m.tenant_id
       and rp.permission_key = 'request.assign'
     where m.tenant_id = ${tenantId}
       and m.status = 'active'
     group by m.id
    having bool_or(rp.effect = 'allow') and not bool_or(rp.effect = 'deny')
  `);

  return rowsOf<{ member_id: string }>(result).map((row) => row.member_id);
}

/**
 * Re-reads one work order and writes the reminder it is due, if any.
 *
 * The evaluation happens here, not in the sweep, because everything the rule
 * needs — the priority, the live assignment, the acknowledgement — is only
 * readable inside the tenant transaction. A settled request is skipped: nothing
 * is more annoying than a nudge about work somebody already closed.
 */
export async function applyWorkOrderReminder(
  tx: Transaction,
  tenantId: string,
  workOrderId: string,
  now: Date,
): Promise<ReminderNotification[]> {
  const [order] = await tx
    .select({
      status: workOrders.status,
      startedAt: workOrders.startedAt,
      requestId: workOrders.requestId,
      priority: maintenanceRequests.priority,
      requestStatus: maintenanceRequests.status,
    })
    .from(workOrders)
    .innerJoin(
      maintenanceRequests,
      and(
        eq(maintenanceRequests.id, workOrders.requestId),
        eq(maintenanceRequests.tenantId, workOrders.tenantId),
      ),
    )
    .where(
      and(
        eq(workOrders.tenantId, tenantId),
        eq(workOrders.id, workOrderId),
        isNull(workOrders.deletedAt),
      ),
    );

  if (order === undefined) return [];
  if (['resolved', 'closed', 'rejected', 'cancelled'].includes(order.requestStatus)) return [];

  // The lead answers for the job; a helper-only assignment still resolves to the
  // earliest live assignee, so a team without an explicit lead is not invisible.
  const [assignee] = await tx
    .select({
      memberId: workOrderAssignments.memberId,
      assignedAt: workOrderAssignments.assignedAt,
      respondedAt: workOrderAssignments.respondedAt,
    })
    .from(workOrderAssignments)
    .where(
      and(
        eq(workOrderAssignments.tenantId, tenantId),
        eq(workOrderAssignments.workOrderId, workOrderId),
        isNull(workOrderAssignments.unassignedAt),
      ),
    )
    .orderBy(sql`case when ${workOrderAssignments.role} = 'lead' then 0 else 1 end`)
    .limit(1);

  const action = evaluateWorkOrderReminder(
    {
      status: order.status as
        'assigned' | 'in_progress' | 'waiting_parts' | 'completed' | 'cancelled',
      priority: order.priority as RequestPriority,
      assignedAt: assignee?.assignedAt ?? null,
      respondedAt: assignee?.respondedAt ?? null,
      startedAt: order.startedAt,
    },
    now,
  );

  if (action.kind === 'none') return [];

  const stage = action.kind === 'technician_no_response' ? action.stage : ('stale' as const);
  const day = reminderDayKey(now);
  const payload = { requestId: order.requestId, workOrderId, stage };

  // A nudge has one recipient: whoever was given the work. An escalation has
  // many: whoever can hand it to somebody else.
  const recipients =
    stage === 'escalate'
      ? await dispatcherMemberIds(tx, tenantId)
      : assignee === undefined
        ? []
        : [assignee.memberId];

  const created: ReminderNotification[] = [];
  for (const recipientMemberId of recipients) {
    const notification = await insertNotification(tx, {
      tenantId,
      recipientMemberId,
      type: 'work_order_reminder',
      requestId: order.requestId,
      payload,
      entityId: workOrderId,
      version: `${stage}:${day}`,
    });
    if (notification !== null) created.push(notification);
  }

  return created;
}

/** What a resolution follow-up did, for the sweep's log line. */
export interface ResolutionOutcome {
  reminder: ReminderNotification | null;
  closed: ReminderNotification | null;
}

/**
 * Re-reads one resolved request and either nudges the requester or closes it.
 *
 * The close is a compare-and-set on `status = 'resolved'`: two workers that read
 * the same row cannot both close it, and the loser writes nothing — no second
 * timeline entry, no second notification. `reopen_count` is untouched because a
 * system close is not a reopen (edge Q64); the requester can still reopen inside
 * the window the reopen rules allow, and a request closed by the clock is
 * indistinguishable from one closed by a manager in every report.
 */
export async function applyResolutionFollowUp(
  tx: Transaction,
  tenantId: string,
  requestId: string,
  now: Date,
): Promise<ResolutionOutcome> {
  const [request] = await tx
    .select({
      status: maintenanceRequests.status,
      resolvedAt: maintenanceRequests.resolvedAt,
      requesterMemberId: maintenanceRequests.requesterMemberId,
    })
    .from(maintenanceRequests)
    .where(
      and(
        eq(maintenanceRequests.tenantId, tenantId),
        eq(maintenanceRequests.id, requestId),
        isNull(maintenanceRequests.deletedAt),
      ),
    );

  if (request === undefined) return { reminder: null, closed: null };

  const action = evaluateResolutionFollowUp(
    { status: request.status as 'resolved', resolvedAt: request.resolvedAt },
    now,
  );

  if (action.kind === 'none') return { reminder: null, closed: null };

  if (action.kind === 'remind') {
    const reminder = await insertNotification(tx, {
      tenantId,
      recipientMemberId: request.requesterMemberId,
      type: 'request_resolution_reminder',
      requestId,
      payload: { requestId },
      entityId: requestId,
      version: `remind:${reminderDayKey(now)}`,
    });
    return { reminder, closed: null };
  }

  const closedRows = await tx
    .update(maintenanceRequests)
    .set({ status: 'closed', closedAt: now, updatedAt: now })
    .where(
      and(
        eq(maintenanceRequests.tenantId, tenantId),
        eq(maintenanceRequests.id, requestId),
        eq(maintenanceRequests.status, 'resolved'),
      ),
    )
    .returning({ id: maintenanceRequests.id });

  // Somebody closed it (or reopened it) between the read and the write.
  if (closedRows.length === 0) return { reminder: null, closed: null };

  await tx.insert(activityEvents).values({
    tenantId,
    requestId,
    type: 'status_changed',
    // No actor: this is the system closing a request nobody confirmed.
    data: {
      from: 'resolved',
      to: 'closed',
      reason: 'auto_closed_unconfirmed_resolution',
      afterDays: 7,
    },
  });

  const closed = await insertNotification(tx, {
    tenantId,
    recipientMemberId: request.requesterMemberId,
    type: 'request_status_changed',
    requestId,
    payload: { requestId, status: 'closed', reason: 'auto_closed' },
    entityId: requestId,
    // The resolution time is part of the key, not the constant `auto-closed`: a
    // request reopened and resolved again is a new decision and deserves its own
    // message, while two passes over the same close still collide.
    version: `auto-closed:${(request.resolvedAt ?? now).toISOString()}`,
  });

  return { reminder: null, closed };
}
