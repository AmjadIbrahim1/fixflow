import { describe, expect, it } from 'vitest';

import {
  AUTO_CLOSE_MS,
  DAY_MS,
  RESOLUTION_REMINDER_MS,
  RESPONSE_TIMEOUT_MS,
  STALE_IN_PROGRESS_MS,
  evaluateResolutionFollowUp,
  evaluateWorkOrderReminder,
  reminderBucketKey,
  reminderDayKey,
} from './reminders.js';

/**
 * The reminder rules (P8-T6), driven by a clock the test owns.
 *
 * Every case moves the clock rather than waiting for one: a threshold that is
 * one millisecond early must produce nothing and one millisecond late must
 * produce exactly one message. That pair of assertions is the whole contract, and
 * it is the one a timing bug hides behind.
 */

const NOW = new Date('2026-11-30T12:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

function assigned(overrides: Partial<Parameters<typeof evaluateWorkOrderReminder>[0]> = {}) {
  return {
    status: 'assigned' as const,
    priority: 'high' as const,
    assignedAt: ago(RESPONSE_TIMEOUT_MS.high),
    respondedAt: null,
    startedAt: null,
    ...overrides,
  };
}

describe('evaluateWorkOrderReminder', () => {
  it('stays silent until the priority window has actually closed', () => {
    // One millisecond short of the window.
    const early = evaluateWorkOrderReminder(
      assigned({ assignedAt: new Date(NOW.getTime() - RESPONSE_TIMEOUT_MS.high + 1) }),
      NOW,
    );
    expect(early.kind).toBe('none');

    // Exactly at the window: the first nudge is due.
    const due = evaluateWorkOrderReminder(assigned(), NOW);
    expect(due.kind).toBe('technician_no_response');
    if (due.kind !== 'technician_no_response') throw new Error('unreachable');
    expect(due.stage).toBe('nudge');
    // The window closed exactly now: assigned two windows ago plus one window.
    expect(due.dueAt.toISOString()).toBe(NOW.toISOString());
    expect(due.overdueMs).toBe(0);
  });

  it('uses a shorter window for critical work and escalates on the second window', () => {
    const justLate = evaluateWorkOrderReminder(
      assigned({ priority: 'critical', assignedAt: ago(RESPONSE_TIMEOUT_MS.critical + 1) }),
      NOW,
    );
    expect(justLate.kind).toBe('technician_no_response');
    if (justLate.kind !== 'technician_no_response') throw new Error('unreachable');
    expect(justLate.stage).toBe('nudge');

    // Two full critical windows with no acknowledgement is a dispatcher problem.
    const twice = evaluateWorkOrderReminder(
      assigned({ priority: 'critical', assignedAt: ago(RESPONSE_TIMEOUT_MS.critical * 2) }),
      NOW,
    );
    expect(twice.kind).toBe('technician_no_response');
    if (twice.kind !== 'technician_no_response') throw new Error('unreachable');
    expect(twice.stage).toBe('escalate');
  });

  it('never nudges an acknowledged, unassigned, or finished order', () => {
    expect(evaluateWorkOrderReminder(assigned({ respondedAt: ago(DAY_MS) }), NOW).kind).toBe(
      'none',
    );
    expect(evaluateWorkOrderReminder(assigned({ assignedAt: null }), NOW).kind).toBe('none');
    expect(evaluateWorkOrderReminder(assigned({ status: 'completed' }), NOW).kind).toBe('none');
    expect(evaluateWorkOrderReminder(assigned({ status: 'cancelled' }), NOW).kind).toBe('none');
  });

  it('reminds a stalled in-progress order once a day of silence has passed', () => {
    const early = evaluateWorkOrderReminder(
      assigned({
        status: 'in_progress',
        assignedAt: ago(DAY_MS),
        startedAt: new Date(NOW.getTime() - STALE_IN_PROGRESS_MS + 1),
      }),
      NOW,
    );
    expect(early.kind).toBe('none');

    const stale = evaluateWorkOrderReminder(
      assigned({ status: 'in_progress', startedAt: ago(STALE_IN_PROGRESS_MS) }),
      NOW,
    );
    expect(stale.kind).toBe('stale_in_progress');

    // Waiting for parts is a reported pause, not silence.
    expect(
      evaluateWorkOrderReminder(
        assigned({ status: 'waiting_parts', startedAt: ago(STALE_IN_PROGRESS_MS * 5) }),
        NOW,
      ).kind,
    ).toBe('none');
  });
});

describe('evaluateResolutionFollowUp', () => {
  it('waits, then reminds at three days, then auto-closes at seven', () => {
    expect(
      evaluateResolutionFollowUp(
        { status: 'resolved', resolvedAt: new Date(NOW.getTime() - RESOLUTION_REMINDER_MS + 1) },
        NOW,
      ).kind,
    ).toBe('none');

    expect(
      evaluateResolutionFollowUp(
        { status: 'resolved', resolvedAt: new Date(NOW.getTime() - RESOLUTION_REMINDER_MS) },
        NOW,
      ).kind,
    ).toBe('remind');

    expect(
      evaluateResolutionFollowUp(
        { status: 'resolved', resolvedAt: new Date(NOW.getTime() - AUTO_CLOSE_MS) },
        NOW,
      ).kind,
    ).toBe('auto_close');
  });

  it('ignores a request that is not resolved', () => {
    expect(
      evaluateResolutionFollowUp({ status: 'in_progress', resolvedAt: ago(30 * DAY_MS) }, NOW).kind,
    ).toBe('none');
    expect(
      evaluateResolutionFollowUp({ status: 'closed', resolvedAt: ago(30 * DAY_MS) }, NOW).kind,
    ).toBe('none');
    expect(evaluateResolutionFollowUp({ status: 'resolved', resolvedAt: null }, NOW).kind).toBe(
      'none',
    );
  });
});

describe('reminderDayKey', () => {
  it('buckets by UTC day so one pass a day gets through and the rest collide', () => {
    expect(reminderDayKey(new Date('2026-11-30T00:00:00.000Z'))).toBe('2026-11-30');
    expect(reminderDayKey(new Date('2026-11-30T23:59:59.999Z'))).toBe('2026-11-30');
    expect(reminderDayKey(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12-01');
  });
});

describe('reminderBucketKey', () => {
  it('buckets job ids by UTC hour, without a colon', () => {
    expect(reminderBucketKey(new Date('2026-11-30T12:00:00.000Z'))).toBe('2026-11-30T12');
    expect(reminderBucketKey(new Date('2026-11-30T12:59:59.999Z'))).toBe('2026-11-30T12');
    expect(reminderBucketKey(new Date('2026-11-30T13:00:00.000Z'))).toBe('2026-11-30T13');
    // BullMQ rejects a custom job id containing a colon; the bucket is a prefix.
    expect(reminderBucketKey(new Date('2026-11-30T12:00:00.000Z'))).not.toContain(':');
  });
});
