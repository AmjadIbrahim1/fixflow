import { describe, expect, it } from 'vitest';

import {
  MAX_PREVENTIVE_INTERVAL_DAYS,
  PREVENTIVE_DAY_MS,
  isPreventiveMode,
  isScheduleDue,
  missedCycles,
  nextSlotAfter,
  preventiveIntervalMs,
  resumeFromCompletion,
} from './preventive.js';

/**
 * Preventive timing (P10-T5).
 *
 * The two rules worth pinning are the ones a downtime makes expensive: five
 * missed cycles are still **one** generation and the schedule lands on the next
 * *future* slot, and a slot exactly at `now` is consumed rather than handed back
 * so the next scan cannot generate the same cycle twice.
 */
const DAY = PREVENTIVE_DAY_MS;
const at = (iso: string) => new Date(iso);

describe('preventive timing', () => {
  it('clamps an interval to the documented range', () => {
    expect(preventiveIntervalMs(7)).toBe(7 * DAY);
    expect(preventiveIntervalMs(0)).toBe(DAY);
    expect(preventiveIntervalMs(-3)).toBe(DAY);
    expect(preventiveIntervalMs(9_999)).toBe(MAX_PREVENTIVE_INTERVAL_DAYS * DAY);
    expect(preventiveIntervalMs(2.9)).toBe(2 * DAY);
  });

  it('counts how many cycles a gap missed', () => {
    const anchor = at('2026-01-01T09:00:00.000Z');
    // Exactly five weekly slots have elapsed by day 35.
    expect(missedCycles(anchor, 7, at('2026-02-05T09:00:00.000Z'))).toBe(5);
    expect(missedCycles(anchor, 7, at('2026-02-05T08:59:59.999Z'))).toBe(4);
    expect(missedCycles(anchor, 7, at('2026-01-03T09:00:00.000Z'))).toBe(0);
    expect(missedCycles(anchor, 7, at('2025-12-01T09:00:00.000Z'))).toBe(0);
  });

  it('returns the first slot strictly after now, five missed cycles later', () => {
    const anchor = at('2026-01-01T09:00:00.000Z');
    const now = at('2026-02-05T12:00:00.000Z'); // just past the fifth weekly slot

    // Not the missed slot (that one is being generated now), and not the one after
    // it — the next *strictly future* slot.
    expect(nextSlotAfter(anchor, 7, now).toISOString()).toBe('2026-02-12T09:00:00.000Z');
  });

  it('lands on the following slot when now is exactly on a slot', () => {
    const anchor = at('2026-01-01T00:00:00.000Z');
    const now = at('2026-01-08T00:00:00.000Z');

    expect(nextSlotAfter(anchor, 7, now).toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });

  it('answers whether a schedule is due, and treats null as waiting', () => {
    const now = at('2026-03-01T00:00:00.000Z');
    expect(isScheduleDue(at('2026-03-01T00:00:00.000Z'), now)).toBe(true);
    expect(isScheduleDue(at('2026-02-28T23:59:59.999Z'), now)).toBe(true);
    expect(isScheduleDue(at('2026-03-01T00:00:00.001Z'), now)).toBe(false);
    expect(isScheduleDue(null, now)).toBe(false);
  });

  it('schedules from the actual completion, not the planned slot', () => {
    const completed = at('2026-03-10T15:30:00.000Z');
    expect(resumeFromCompletion(completed, 30).toISOString()).toBe('2026-04-09T15:30:00.000Z');
    // The same instant an interval later is where a monthly schedule lands.
    expect(resumeFromCompletion(completed, 30).getTime()).toBe(completed.getTime() + 30 * DAY);
  });

  it('recognises only the two recurrence types', () => {
    expect(isPreventiveMode('fixed_interval')).toBe(true);
    expect(isPreventiveMode('from_completion')).toBe(true);
    expect(isPreventiveMode('weekly')).toBe(false);
  });
});
