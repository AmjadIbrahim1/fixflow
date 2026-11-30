import type { RequestPriority } from './request-status.js';

/**
 * SLA deadline arithmetic (P7-T2).
 *
 * Everything here is pure: dates in, dates out, no clock of its own. That is what
 * makes the rules testable at a DST boundary, at a leap second, and after a
 * reopen, without a database, a queue, or a sleeping test.
 *
 * **Durations are absolute, in UTC (R8).** A 24-hour target means 24 elapsed
 * hours, not "the same wall-clock time tomorrow". Egypt observes DST, so the two
 * are not the same thing twice a year: a calendar-based target would hand one
 * request 23 hours and the next 25, and a breach report built on that cannot be
 * defended to the person who was late. Absolute UTC milliseconds also mean the
 * arithmetic below works on a machine in any timezone.
 *
 * **Multipliers shorten the target by priority, they do not lengthen it.** A
 * critical request gets half the time, a high one three quarters; medium and low
 * are the baseline. Written this way there is exactly one number to configure per
 * priority that is not the default, and a policy cannot accidentally make
 * anything *easier* than its own stated target.
 */

/** The parts of a policy the arithmetic needs — no ids, no tenant, no flags. */
export interface SlaPolicyTiming {
  responseMinutes: number;
  resolutionMinutes: number;
  /** Statuses during which the clock stops (edge Q56). */
  pauseStatuses: readonly string[];
  /** Applied to critical requests. `1` disables the shortcut. */
  criticalMultiplier: number;
  /** Applied to high requests. `1` disables the shortcut. */
  highMultiplier: number;
}

/** A running clock, as the database stores it. */
export interface SlaClock {
  startedAt: Date;
  responseDueAt: Date;
  /** Set by the first move to In Progress; null until somebody responds. */
  responseMetAt: Date | null;
  resolutionDueAt: Date;
  pausedTotalSeconds: number;
  /** Non-null while paused: when the current pause began. */
  pausedAt: Date | null;
  completedAt: Date | null;
  /**
   * Set by the scanner when any target is missed (edge Q60). Optional because the
   * pure arithmetic does not need it; a badge or queue that receives it must show
   * the breach even when the *resolution* deadline is still ahead.
   */
  breachedAt?: Date | null;
}

/**
 * The multiplier a priority gets.
 *
 * Unknown priorities fall back to the baseline rather than throwing: the database
 * CHECK constrains the column, and a pure function that throws on a value it did
 * not expect would make every caller responsible for validating input it already
 * receives from a constrained column.
 */
export function priorityMultiplier(
  priority: RequestPriority,
  policy: Pick<SlaPolicyTiming, 'criticalMultiplier' | 'highMultiplier'>,
): number {
  switch (priority) {
    case 'critical':
      return policy.criticalMultiplier;
    case 'high':
      return policy.highMultiplier;
    case 'medium':
    case 'low':
      return 1;
  }
}

/**
 * The two targets for a request that starts now.
 *
 * Response is computed from the same start and the same multiplier, so a critical
 * request's 30-minute response promise really is half of a 60-minute baseline —
 * and `resolutionDueAt` is always at or after `responseDueAt`, which the schema
 * also asserts.
 */
export function computeDeadlines(
  startedAt: Date,
  policy: SlaPolicyTiming,
  multiplier: number,
): { responseDueAt: Date; resolutionDueAt: Date } {
  // At least one whole minute, whatever the arithmetic says. A one-minute target
  // with a fractional multiplier rounds to zero otherwise, and a zero-length
  // promise is born breached: every scan pass would escalate it forever.
  const scale = (minutes: number): number => Math.max(1, Math.round(minutes * multiplier)) * 60_000;

  return {
    responseDueAt: new Date(startedAt.getTime() + scale(policy.responseMinutes)),
    resolutionDueAt: new Date(startedAt.getTime() + scale(policy.resolutionMinutes)),
  };
}

/** Whether a status stops the clock for this policy. */
export function pausesClock(
  status: string,
  policy: Pick<SlaPolicyTiming, 'pauseStatuses'>,
): boolean {
  return policy.pauseStatuses.includes(status);
}

/**
 * Starts a pause, or returns the clock unchanged if it is already paused.
 *
 * Idempotent on purpose: a request can move to `waiting_parts` twice (waiting for
 * one part, then another) and a second pause must not restart the accumulator or
 * overwrite the start of the current one. Idempotence is also what makes a retried
 * job safe.
 *
 * The return type is `SlaClock`, not a generic `T`. A `T extends SlaClock` return
 * lets a caller pass `{ pausedAt: null }` and receive a type claiming it is still
 * null — which is exactly what a test that passed a narrowed object then read
 * `pausedAt` did, and TypeScript correctly called it `never`.
 */
export function pauseClock(clock: SlaClock, now: Date): SlaClock {
  if (clock.pausedAt !== null || clock.completedAt !== null) return clock;
  return { ...clock, pausedAt: now };
}

/**
 * Ends the current pause, pushing both targets out by the paused duration.
 *
 * Both targets move, not just the resolution one: a request that waited three days
 * for a part did not get three extra days to *respond* — it got three extra days
 * against a clock that was stopped. Moving only the resolution target would make
 * an already-satisfied response target look breached once the pause exceeded it.
 */
export function resumeClock(clock: SlaClock, now: Date): SlaClock {
  if (clock.pausedAt === null) return clock;

  const pausedSeconds = Math.max(0, Math.round((now.getTime() - clock.pausedAt.getTime()) / 1000));
  const shift = pausedSeconds * 1000;

  return {
    ...clock,
    pausedAt: null,
    pausedTotalSeconds: clock.pausedTotalSeconds + pausedSeconds,
    responseDueAt: new Date(clock.responseDueAt.getTime() + shift),
    resolutionDueAt: new Date(clock.resolutionDueAt.getTime() + shift),
  };
}

/**
 * The due date as of `now`, accounting for a pause that is still running.
 *
 * The stored `resolutionDueAt` is the deadline *excluding* the pause in progress —
 * it has not been written yet, because writing on every scan would turn a read
 * into a write loop. A badge rendered during a pause must therefore add the
 * elapsed pause before deciding whether the request is late, and this is the one
 * function that does it.
 */
export function effectiveDueAt(
  clock: SlaClock,
  target: 'response' | 'resolution',
  now: Date,
): Date {
  const stored = target === 'response' ? clock.responseDueAt : clock.resolutionDueAt;
  if (clock.pausedAt === null) return stored;

  const elapsed = Math.max(0, now.getTime() - clock.pausedAt.getTime());
  return new Date(stored.getTime() + elapsed);
}

/**
 * Where a clock stands, for a badge or a queue (P7-T5).
 *
 * `met` and `completed` are distinct from `on_track` because they answer a
 * different question: "is this still something to worry about?" A resolved request
 * that beat its target is not on track — it is finished, and showing it in a
 * workload view as if it still had time left would be wrong.
 *
 * `breached` wins over `at_risk`: a missed target is a fact, while `at_risk` is a
 * prediction, and a row cannot be both.
 */
export type SlaState = 'met' | 'completed' | 'breached' | 'at_risk' | 'on_track';

/** Inside this fraction of the window remaining, a clock is "at risk". */
export const AT_RISK_THRESHOLD = 0.2;

export interface SlaStateInput {
  clock: SlaClock;
  /** The policy's resolution target in minutes, for the at-risk proportion. */
  resolutionMinutes: number;
  /**
   * The multiplier the instance was given at creation, so the at-risk window is
   * measured against the window this request actually has. Omitting it is the same
   * as `1`; a critical request is promised half the time, so its "last 20 %" is
   * half as long in minutes.
   */
  multiplier?: number;
  now: Date;
}

/**
 * The state of the *resolution* target, which is the one that decides "is this
 * request late".
 *
 * The response target has its own flag (a boolean, because a missed response is
 * either true or false and has no remaining-time window to be "at risk" in); this
 * function is about the clock the overdue queue sorts by.
 */
export function slaState(input: SlaStateInput): SlaState {
  const { clock, now } = input;

  if (clock.completedAt !== null) {
    // A recorded breach does not disappear because work finished later: the
    // promise was missed, and edge Q60 requires the flag to remain visible.
    if (clock.breachedAt != null) return 'breached';
    // Completed late is still breached: finishing does not erase the miss.
    const due = clock.resolutionDueAt;
    return clock.completedAt.getTime() > due.getTime() ? 'breached' : 'completed';
  }

  // A missed *response* is a breach even while the resolution deadline is still
  // ahead; the badge used to read "on track" between the two deadlines.
  if (clock.breachedAt != null) return 'breached';

  const due = effectiveDueAt(clock, 'resolution', now);
  const remaining = due.getTime() - now.getTime();
  if (remaining <= 0) return 'breached';

  // The window is the policy's target, multiplied and shifted the same way the
  // deadline was — measured from the deadline backwards, which is exact even when
  // a pause has moved it.
  const windowMs = Math.max(
    1,
    Math.round(input.resolutionMinutes * (input.multiplier ?? 1)) * 60_000,
  );
  return remaining <= windowMs * AT_RISK_THRESHOLD ? 'at_risk' : 'on_track';
}

/**
 * Whether the response target was missed.
 *
 * `null` means the target is still ahead of us and nobody has responded yet;
 * `false` means a response landed in time; `true` means it is past due with no
 * response. Kept separate from `slaState` because "did we answer?" and "did we
 * finish?" are two promises, and edge Q59 makes the first one start only at In
 * Progress.
 */
export function responseMissed(clock: SlaClock, now: Date): boolean | null {
  const due = effectiveDueAt(clock, 'response', now);
  if (clock.responseMetAt !== null) {
    // A response that landed after the target is a miss, not a success. The old
    // `false` for every recorded response made a late start read as "Responded
    // within the target" in the badge.
    return clock.responseMetAt.getTime() > due.getTime();
  }
  // `<=`, like `slaState`'s breach test: at the exact instant a target is due it is
  // already missed. The scanner uses the same rule, so the badge and the escalation
  // can never disagree about which side of the boundary a clock is on.
  return due.getTime() <= now.getTime() ? true : null;
}

/**
 * Records the first move to In Progress as the response (edge Q59).
 *
 * Assignment is deliberately not a response: a job nobody has started has not been
 * answered from the requester's point of view. A second In Progress transition
 * keeps the first timestamp — the promise was kept once.
 */
export function markResponded(clock: SlaClock, now: Date): SlaClock {
  if (clock.responseMetAt !== null) return clock;
  return { ...clock, responseMetAt: now };
}

/**
 * Freezes the clock when the work is resolved.
 *
 * Resuming first is not a detail: a request resolved *while paused* still spent
 * that pause not knowing whether it was late, and freezing the unadjusted deadline
 * would record a due date that never applied. Settling it here means the stored
 * row is the truth, and `slaState` can compare two stored timestamps without
 * knowing anything about pauses.
 *
 * Idempotent, so a duplicate completion event cannot move the completion time and
 * silently turn a breach into an on-time finish.
 */
export function completeClock(clock: SlaClock, now: Date): SlaClock {
  if (clock.completedAt !== null) return clock;
  const settled = resumeClock(clock, now);
  return { ...settled, completedAt: now };
}

/**
 * Restarts the resolution clock for a reopen (edge Q64).
 *
 * "New resolution clock, same response result": the response already happened (or
 * already did not), so `responseMetAt` and `responseDueAt` are left exactly as the
 * first cycle recorded them — that promise is settled and rewriting it would make
 * the history lie. Only the resolution target is made again, from now.
 *
 * `reopenCount` is what a report reads to separate "fixed once" from "fixed after
 * being sent back".
 */
export function restartForReopen<T extends SlaClock & { reopenCount: number }>(
  clock: T,
  now: Date,
  policy: SlaPolicyTiming,
  multiplier: number,
): T {
  const { resolutionDueAt } = computeDeadlines(now, policy, multiplier);
  return {
    ...clock,
    resolutionDueAt,
    completedAt: null,
    pausedAt: null,
    pausedTotalSeconds: 0,
    reopenCount: clock.reopenCount + 1,
  };
}
