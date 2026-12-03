/**
 * Preventive maintenance timing (P10-T5).
 *
 * A schedule is an *interval* and an *anchor*, and the two questions the product
 * asks of it are answered here so the worker, the API, and the tests cannot
 * disagree about them:
 *
 *  1. **When is this due?** — `nextRunAt <= now`.
 *  2. **After generating, when is it due again?** — the first slot strictly
 *     after `now`, stepping whole intervals from the anchor. That single rule is
 *     what makes edge Q86 true: a worker that was down for five cycles generates
 *     **one** request and skips straight to the next future slot, instead of
 *     replaying five weeks of missed work.
 *
 * Durations are absolute (24-hour days, UTC), the same decision the SLA engine
 * made (R8): an interval is elapsed time, not a wall-clock appointment, so a DST
 * boundary cannot make a weekly schedule drift by an hour.
 */

/** The two recurrence types edge Q88 asks for. */
export const PREVENTIVE_MODES = ['fixed_interval', 'from_completion'] as const;

export type PreventiveMode = (typeof PREVENTIVE_MODES)[number];

/** One day, in milliseconds. Absolute, like every other duration in the product. */
export const PREVENTIVE_DAY_MS = 24 * 60 * 60_000;

/** A schedule shorter than a day is a mistake; longer than a year is a typo. */
export const MIN_PREVENTIVE_INTERVAL_DAYS = 1;
export const MAX_PREVENTIVE_INTERVAL_DAYS = 365;

/** A whole-day interval in milliseconds, clamped to the documented range. */
export function preventiveIntervalMs(intervalDays: number): number {
  const days = Math.min(
    MAX_PREVENTIVE_INTERVAL_DAYS,
    Math.max(MIN_PREVENTIVE_INTERVAL_DAYS, Math.trunc(intervalDays)),
  );
  return days * PREVENTIVE_DAY_MS;
}

/**
 * The first slot **strictly after** `now`, stepping from `anchor`.
 *
 * Strictly after, not “at or after”: the caller has just handled the slot at
 * `now`, so returning it again would make the next scan generate the same cycle
 * twice. A `now` exactly on a slot therefore yields the following slot.
 */
export function nextSlotAfter(anchor: Date, intervalDays: number, now: Date): Date {
  const step = preventiveIntervalMs(intervalDays);
  const elapsed = now.getTime() - anchor.getTime();

  // `elapsed < 0` cannot happen for a schedule generated from the past, but the
  // arithmetic is defined anyway: a slot in the future is one interval out.
  const steps = elapsed < 0 ? 1 : Math.floor(elapsed / step) + 1;
  return new Date(anchor.getTime() + steps * step);
}

/**
 * How many whole slots have passed since the anchor, i.e. how many cycles were
 * missed. Zero means the schedule is on time.
 *
 * Reported rather than acted on: the product generates one request no matter how
 * large the number, and the log line is where the downtime becomes visible.
 */
export function missedCycles(anchor: Date, intervalDays: number, now: Date): number {
  const step = preventiveIntervalMs(intervalDays);
  const elapsed = now.getTime() - anchor.getTime();
  return elapsed <= 0 ? 0 : Math.floor(elapsed / step);
}

/** Whether a schedule is due. A null `nextRunAt` waits for a completion. */
export function isScheduleDue(nextRunAt: Date | null, now: Date): boolean {
  return nextRunAt !== null && nextRunAt.getTime() <= now.getTime();
}

/**
 * When a `from_completion` schedule is due after its generated work finishes.
 *
 * The anchor is the **actual** completion, not the planned slot: the point of
 * `from_completion` is that a job which took three weeks pushes the next one out,
 * rather than piling a second one on top of work that just ended.
 */
export function resumeFromCompletion(completedAt: Date, intervalDays: number): Date {
  return new Date(completedAt.getTime() + preventiveIntervalMs(intervalDays));
}

/** Whether a value is one of the two recurrence types. */
export function isPreventiveMode(value: string): value is PreventiveMode {
  return (PREVENTIVE_MODES as readonly string[]).includes(value);
}
