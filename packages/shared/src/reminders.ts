import type { RequestPriority, RequestStatus } from './request-status.js';

/**
 * When a nudge is due (P8-T6).
 *
 * This module is deliberately pure: every function takes the clock as an
 * argument. "Remind after thirty minutes" is a rule about two timestamps, and a
 * rule that reads `Date.now()` internally can only be tested by waiting — which
 * means it is tested by not being tested. The worker passes one timestamp per
 * pass, so every threshold in one sweep is measured against the same instant.
 *
 * The numbers come from `edgeCases.md` §15, adopted in `Plan.md` §0.3:
 *
 *  - the technician's response window depends on the request's priority, because
 *    a critical leak and a squeaky hinge are not the same promise;
 *  - an in-progress order with no update for a day is stale;
 *  - a resolved request gets one reminder after three days and is closed
 *    automatically after seven, which is the point at which "waiting for the
 *    resident" stops being patience and becomes a forgotten request.
 *
 * **Two stages for no response, not one.** The first overdue window nudges the
 * assignee; a second full window means the person has now ignored a nudge as
 * well, and that is a dispatcher's problem rather than the worker's. Reassigning
 * automatically is not done here — nothing knows who is free, and moving a job
 * away from someone who is on their way is worse than telling a manager.
 */

/** Milliseconds in a day, named because several windows below are measured in days. */
export const DAY_MS = 86_400_000;

/**
 * How long a technician has to respond, by the request's priority (edge Q48).
 *
 * `medium` and `low` share the 24-hour window on purpose: the edge-case sheet
 * asks for priority-based timeouts and suggests one value for Critical, and
 * inventing a fifth number nobody asked for is how a policy becomes folklore.
 */
export const RESPONSE_TIMEOUT_MS: Record<RequestPriority, number> = {
  critical: 30 * 60_000,
  high: 4 * 60 * 60_000,
  medium: 24 * 60 * 60_000,
  low: 24 * 60 * 60_000,
};

/** An in-progress order with no update for this long is stale (edge Q55). */
export const STALE_IN_PROGRESS_MS = DAY_MS;

/** The resident's first nudge after the work was marked resolved (edge Q46). */
export const RESOLUTION_REMINDER_MS = 3 * DAY_MS;

/** After this, an unconfirmed resolution is closed by the system (edge Q46). */
export const AUTO_CLOSE_MS = 7 * DAY_MS;

/** A pending upload with no request after this is an orphan (edge Q67). */
export const PENDING_UPLOAD_TTL_MS = DAY_MS;

/** How long a soft-deleted row is kept before its purge (edge Q70). */
export const SOFT_DELETE_RETENTION_MS = 30 * DAY_MS;

/** The grace window before a deleted organization is purged (edge Q17). */
export const ORGANIZATION_GRACE_MS = 30 * DAY_MS;

/** Which of the two no-response messages is due. */
export type WorkOrderReminderStage = 'nudge' | 'escalate';

/** What the evaluator read about one work order. */
export interface WorkOrderReminderInput {
  status: 'assigned' | 'in_progress' | 'waiting_parts' | 'completed' | 'cancelled';
  /** The parent request's priority: the response window follows it (R4). */
  priority: RequestPriority;
  /** The earliest live assignment's `assigned_at`, or null when nobody is assigned. */
  assignedAt: Date | null;
  /** The lead's `responded_at`; null means the technician has not acknowledged. */
  respondedAt: Date | null;
  /** When the technician started the order, if they have. */
  startedAt: Date | null;
}

/**
 * The one reminder action this order needs, if any.
 *
 * A completed or cancelled order never reminds anybody, and an acknowledged
 * assignment never produces a no-response message — the acknowledgement is the
 * whole signal the rule waits for.
 */
export type WorkOrderReminder =
  | { kind: 'none' }
  | {
      kind: 'technician_no_response';
      stage: WorkOrderReminderStage;
      /** The instant the window closed; kept so the message can say how late it is. */
      dueAt: Date;
      overdueMs: number;
    }
  | { kind: 'stale_in_progress'; dueAt: Date; overdueMs: number };

export function evaluateWorkOrderReminder(
  input: WorkOrderReminderInput,
  now: Date,
): WorkOrderReminder {
  if (input.status === 'completed' || input.status === 'cancelled') return { kind: 'none' };

  if (input.status === 'assigned') {
    if (input.respondedAt !== null || input.assignedAt === null) return { kind: 'none' };

    const timeout = RESPONSE_TIMEOUT_MS[input.priority];
    const dueAt = new Date(input.assignedAt.getTime() + timeout);
    const overdueMs = now.getTime() - dueAt.getTime();
    if (overdueMs < 0) return { kind: 'none' };

    return {
      kind: 'technician_no_response',
      // The second full window is when a nudge has also gone unanswered.
      stage: overdueMs >= timeout ? 'escalate' : 'nudge',
      dueAt,
      overdueMs,
    };
  }

  if (input.status === 'in_progress') {
    if (input.startedAt === null) return { kind: 'none' };

    const dueAt = new Date(input.startedAt.getTime() + STALE_IN_PROGRESS_MS);
    const overdueMs = now.getTime() - dueAt.getTime();
    if (overdueMs < 0) return { kind: 'none' };

    return { kind: 'stale_in_progress', dueAt, overdueMs };
  }

  // `waiting_parts` is a deliberate pause, not silence: the technician reported
  // it and the order is honest about why nothing is happening.
  return { kind: 'none' };
}

/** What the evaluator read about one request. */
export interface ResolutionFollowUpInput {
  status: RequestStatus;
  /** When the work was marked resolved; null for every other status. */
  resolvedAt: Date | null;
}

/** The one follow-up a resolved request needs, if any. */
export type ResolutionFollowUp =
  | { kind: 'none' }
  | { kind: 'remind'; dueAt: Date; overdueMs: number }
  | { kind: 'auto_close'; dueAt: Date; overdueMs: number };

export function evaluateResolutionFollowUp(
  input: ResolutionFollowUpInput,
  now: Date,
): ResolutionFollowUp {
  // Only `resolved` waits on somebody. `closed` is already settled, and a
  // reopened request is back in the technician's hands.
  if (input.status !== 'resolved' || input.resolvedAt === null) return { kind: 'none' };

  const resolvedAt = input.resolvedAt.getTime();

  const closeAt = new Date(resolvedAt + AUTO_CLOSE_MS);
  if (now.getTime() >= closeAt.getTime()) {
    return { kind: 'auto_close', dueAt: closeAt, overdueMs: now.getTime() - closeAt.getTime() };
  }

  const remindAt = new Date(resolvedAt + RESOLUTION_REMINDER_MS);
  if (now.getTime() >= remindAt.getTime()) {
    return { kind: 'remind', dueAt: remindAt, overdueMs: now.getTime() - remindAt.getTime() };
  }

  return { kind: 'none' };
}

/**
 * The dedupe bucket for a reminder: the UTC calendar day.
 *
 * Reminders repeat while a problem stays open, but not on every pass: a job that
 * runs every five minutes must not write 288 notifications a day. Bucketing by
 * day means the first pass of the day gets through and every later pass collides
 * on the notification's unique key. UTC rather than the organization's zone
 * because the bucket is an internal idempotency key, not something a person
 * reads; the message's timestamp is presented in the tenant's zone elsewhere.
 */
export function reminderDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * The job-id bucket for a reminder: the **hour**, not the day.
 *
 * The two buckets exist for different reasons and conflating them was a real bug
 * in the first draft. The notification's dedupe key is daily — one nudge a day is
 * enough. The job's id is hourly because the job ledger claims `(tenant, queue,
 * jobId)` permanently: with a daily id, the first nudge would claim the day and
 * the *escalation* later that same day would be skipped as a duplicate. An hourly
 * id lets the second window be seen within an hour, while the notification key
 * still refuses a second row for the same stage on the same day.
 *
 * `toISOString().slice(0, 13)` is `YYYY-MM-DDTHH` — no colon, because BullMQ
 * rejects custom job ids that contain one.
 */
export function reminderBucketKey(now: Date): string {
  return now.toISOString().slice(0, 13);
}
