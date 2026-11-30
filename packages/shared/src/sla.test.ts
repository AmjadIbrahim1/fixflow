import { describe, expect, it } from 'vitest';

import {
  AT_RISK_THRESHOLD,
  completeClock,
  computeDeadlines,
  effectiveDueAt,
  markResponded,
  pauseClock,
  pausesClock,
  priorityMultiplier,
  restartForReopen,
  responseMissed,
  resumeClock,
  slaState,
  type SlaClock,
  type SlaPolicyTiming,
} from './sla.js';

import type { RequestPriority } from './request-status.js';

/**
 * The SLA arithmetic (P7-T2).
 *
 * Every case builds its own dates: no test reads the wall clock, so a failure here
 * is a rule that broke rather than a slow machine. The DST case is the one that
 * justifies the whole "absolute durations in UTC" decision (R8) and would fail
 * against a calendar-based implementation in Egypt's timezone.
 */

const policy: SlaPolicyTiming = {
  responseMinutes: 60,
  resolutionMinutes: 240,
  pauseStatuses: ['waiting_parts'],
  criticalMultiplier: 0.5,
  highMultiplier: 0.75,
};

const start = new Date('2026-03-01T09:00:00.000Z');

/** Minutes as milliseconds, so expectations read as durations. */
function minutes(count: number): number {
  return count * 60_000;
}

function clock(overrides: Partial<SlaClock> = {}): SlaClock {
  return {
    startedAt: start,
    responseDueAt: new Date(start.getTime() + minutes(60)),
    responseMetAt: null,
    resolutionDueAt: new Date(start.getTime() + minutes(240)),
    pausedTotalSeconds: 0,
    pausedAt: null,
    completedAt: null,
    ...overrides,
  };
}

describe('priorityMultiplier', () => {
  it('shortens the targets for critical and high, and leaves the rest alone', () => {
    const cases: Array<[RequestPriority, number]> = [
      ['critical', 0.5],
      ['high', 0.75],
      ['medium', 1],
      ['low', 1],
    ];

    for (const [priority, expected] of cases) {
      expect(priorityMultiplier(priority, policy)).toBe(expected);
    }
  });

  it('honours a policy that disables the shortcut', () => {
    const flat: SlaPolicyTiming = { ...policy, criticalMultiplier: 1, highMultiplier: 1 };
    expect(priorityMultiplier('critical', flat)).toBe(1);
    expect(priorityMultiplier('high', flat)).toBe(1);
  });
});

describe('computeDeadlines', () => {
  it('applies the response and resolution targets at baseline priority', () => {
    const { responseDueAt, resolutionDueAt } = computeDeadlines(start, policy, 1);

    expect(responseDueAt.toISOString()).toBe('2026-03-01T10:00:00.000Z');
    expect(resolutionDueAt.toISOString()).toBe('2026-03-01T13:00:00.000Z');
  });

  it('halves a critical request’s window', () => {
    const { responseDueAt, resolutionDueAt } = computeDeadlines(start, policy, 0.5);

    expect(responseDueAt.toISOString()).toBe('2026-03-01T09:30:00.000Z');
    expect(resolutionDueAt.toISOString()).toBe('2026-03-01T11:00:00.000Z');
  });

  it('rounds the scaled duration to a whole minute rather than emitting seconds', () => {
    // 25 minutes × 0.5 = 12.5 → a 13-minute target, not 12 minutes 30 seconds.
    const odd: SlaPolicyTiming = { ...policy, responseMinutes: 25 };
    const { responseDueAt } = computeDeadlines(start, odd, 0.5);

    expect(responseDueAt.toISOString()).toBe('2026-03-01T09:13:00.000Z');
  });

  it('keeps the resolution target at or after the response target for every priority', () => {
    for (const multiplier of [0.5, 0.75, 1]) {
      const { responseDueAt, resolutionDueAt } = computeDeadlines(start, policy, multiplier);
      expect(resolutionDueAt.getTime()).toBeGreaterThanOrEqual(responseDueAt.getTime());
    }
  });

  /**
   * The reason R8 chose absolute durations. Egypt springs forward on the last
   * Friday of April; a calendar-based "same wall-clock time tomorrow" implementation
   * would return 23 hours here, and every report built on it would be wrong twice a
   * year.
   */
  it('crosses a DST boundary as an absolute UTC duration', () => {
    // 2026-04-23T22:00Z + 240 minutes must land 4 real hours later, whatever the
    // local clock does in between.
    const beforeDst = new Date('2026-04-23T22:00:00.000Z');
    const { resolutionDueAt } = computeDeadlines(beforeDst, policy, 1);

    expect(resolutionDueAt.getTime() - beforeDst.getTime()).toBe(minutes(240));
    expect(resolutionDueAt.toISOString()).toBe('2026-04-24T02:00:00.000Z');
  });
});

describe('pause and resume', () => {
  it('pauses idempotently, keeping the first pause start', () => {
    const first = pauseClock(clock(), new Date(start.getTime() + minutes(10)));
    const second = pauseClock(first, new Date(start.getTime() + minutes(20)));

    expect(second.pausedAt?.toISOString()).toBe(
      new Date(start.getTime() + minutes(10)).toISOString(),
    );
    expect(second.pausedTotalSeconds).toBe(0);
  });

  it('does not pause a completed clock', () => {
    const done = completeClock(clock(), new Date(start.getTime() + minutes(30)));
    const paused = pauseClock(done, new Date(start.getTime() + minutes(40)));

    expect(paused.pausedAt).toBeNull();
  });

  it('accumulates exactly the paused seconds and pushes both targets out', () => {
    const pausedAt = new Date(start.getTime() + minutes(60));
    const paused = pauseClock(clock(), pausedAt);
    const resumed = resumeClock(paused, new Date(pausedAt.getTime() + minutes(90)));

    expect(resumed.pausedTotalSeconds).toBe(90 * 60);
    expect(resumed.pausedAt).toBeNull();
    expect(resumed.responseDueAt.toISOString()).toBe('2026-03-01T11:30:00.000Z');
    expect(resumed.resolutionDueAt.toISOString()).toBe('2026-03-01T14:30:00.000Z');
  });

  it('accumulates across two separate pauses', () => {
    const firstPause = new Date(start.getTime() + minutes(30));
    const afterFirst = resumeClock(
      pauseClock(clock(), firstPause),
      new Date(firstPause.getTime() + minutes(20)),
    );

    const secondPause = new Date(afterFirst.resolutionDueAt.getTime() - minutes(30));
    const afterSecond = resumeClock(
      pauseClock(afterFirst, secondPause),
      new Date(secondPause.getTime() + minutes(10)),
    );

    expect(afterSecond.pausedTotalSeconds).toBe(30 * 60);
    // Both pauses moved the target: 20 minutes, then 10.
    expect(afterSecond.resolutionDueAt.getTime()).toBe(
      start.getTime() + minutes(240) + minutes(20) + minutes(10),
    );
  });

  it('is a no-op when resuming a clock that is not paused', () => {
    const running = clock();
    expect(resumeClock(running, new Date(start.getTime() + minutes(5)))).toBe(running);
  });

  it('never records negative paused time when resuming "before" the pause started', () => {
    const paused = pauseClock(clock(), new Date(start.getTime() + minutes(30)));
    const resumed = resumeClock(paused, new Date(start.getTime() + minutes(10)));

    expect(resumed.pausedTotalSeconds).toBe(0);
  });

  it('tells a policy which statuses stop the clock', () => {
    expect(pausesClock('waiting_parts', policy)).toBe(true);
    expect(pausesClock('in_progress', policy)).toBe(false);
    // A policy may choose not to pause at all.
    expect(pausesClock('waiting_parts', { ...policy, pauseStatuses: [] })).toBe(false);
  });
});

describe('effectiveDueAt', () => {
  it('returns the stored deadline when the clock is running', () => {
    const running = clock();
    const now = new Date(start.getTime() + minutes(120));

    expect(effectiveDueAt(running, 'resolution', now).toISOString()).toBe(
      running.resolutionDueAt.toISOString(),
    );
  });

  it('adds the pause in progress without writing anything', () => {
    const pausedAt = new Date(start.getTime() + minutes(60));
    const paused = pauseClock(clock(), pausedAt);
    const now = new Date(pausedAt.getTime() + minutes(45));

    // 240-minute target, plus the 45 minutes spent paused so far.
    expect(effectiveDueAt(paused, 'resolution', now).toISOString()).toBe(
      '2026-03-01T13:45:00.000Z',
    );
    expect(paused.resolutionDueAt.toISOString()).toBe('2026-03-01T13:00:00.000Z');
  });
});

describe('completing', () => {
  it('freezes the completion time and is idempotent', () => {
    const first = completeClock(clock(), new Date(start.getTime() + minutes(30)));
    const second = completeClock(first, new Date(start.getTime() + minutes(50)));

    expect(first.completedAt?.toISOString()).toBe(
      new Date(start.getTime() + minutes(30)).toISOString(),
    );
    expect(second.completedAt?.getTime()).toBe(first.completedAt?.getTime());
  });

  it('settles a running pause before freezing, so the stored deadline is the truth', () => {
    const pausedAt = new Date(start.getTime() + minutes(60));
    const paused = pauseClock(clock(), pausedAt);
    const done = completeClock(paused, new Date(pausedAt.getTime() + minutes(30)));

    expect(done.pausedAt).toBeNull();
    expect(done.pausedTotalSeconds).toBe(30 * 60);
    expect(done.resolutionDueAt.toISOString()).toBe('2026-03-01T13:30:00.000Z');
  });
});

describe('responseMissed and markResponded', () => {
  it('reports null before the target while nobody has responded', () => {
    expect(responseMissed({ ...clock(), responseMetAt: null }, start)).toBeNull();
  });

  it('reports true once the response target passed without an answer', () => {
    const late = new Date(start.getTime() + minutes(61));
    expect(responseMissed({ ...clock(), responseMetAt: null }, late)).toBe(true);
  });

  it('reports true when the only response landed after the target', () => {
    const late = new Date(start.getTime() + minutes(90));
    const clockWithResponse = { ...clock(), responseMetAt: late };
    // The promise was still broken; the badge and the timeline must say so even
    // though somebody eventually started the work.
    expect(responseMissed(clockWithResponse, new Date(start.getTime() + minutes(120)))).toBe(true);
  });

  it('records only the first response', () => {
    const firstAt = new Date(start.getTime() + minutes(20));
    const first = markResponded({ ...clock(), responseMetAt: null }, firstAt);
    const second = markResponded(first, new Date(start.getTime() + minutes(40)));

    expect(second.responseMetAt?.getTime()).toBe(firstAt.getTime());
  });
});

describe('slaState', () => {
  const state = (overrides: Partial<SlaClock>, now: Date) =>
    slaState({ clock: clock(overrides), resolutionMinutes: 240, now });

  it('is on track well before the deadline', () => {
    expect(state({}, new Date(start.getTime() + minutes(60)))).toBe('on_track');
  });

  it('is at risk inside the last fifth of the window', () => {
    // 240-minute window → at risk for the final 48 minutes.
    const atRiskFrom = start.getTime() + minutes(240) - minutes(240) * AT_RISK_THRESHOLD;
    expect(state({}, new Date(atRiskFrom + minutes(1)))).toBe('at_risk');
    expect(state({}, new Date(atRiskFrom - minutes(1)))).toBe('on_track');
  });

  it('is breached at and past the deadline', () => {
    expect(state({}, new Date(start.getTime() + minutes(240)))).toBe('breached');
    expect(state({}, new Date(start.getTime() + minutes(300)))).toBe('breached');
  });

  it('is completed when finished in time, and breached when finished late', () => {
    const onTime = new Date(start.getTime() + minutes(200));
    const late = new Date(start.getTime() + minutes(260));

    expect(state({ completedAt: onTime }, new Date(start.getTime() + minutes(300)))).toBe(
      'completed',
    );
    expect(state({ completedAt: late }, new Date(start.getTime() + minutes(300)))).toBe('breached');
  });

  it('treats a running pause as time still available', () => {
    const pausedAt = new Date(start.getTime() + minutes(230));
    const now = new Date(start.getTime() + minutes(241));

    // The stored deadline is minute 240, so an unadjusted read says "breached".
    // The 11 minutes spent paused move it to 251 — there is time left, and only
    // the last stretch of it, which is exactly what `at_risk` means.
    expect(state({ pausedAt }, now)).toBe('at_risk');
    expect(slaState({ clock: clock({ pausedAt }), resolutionMinutes: 240, now })).not.toBe(
      'breached',
    );
  });

  it('shows a recorded breach even while the resolution deadline is ahead', () => {
    const breachedAt = new Date(start.getTime() + minutes(61));
    // The response target was missed at minute 61, resolution is due at 240 and
    // it is only minute 120: a "on track" badge would hide a broken promise.
    expect(state({ breachedAt }, new Date(start.getTime() + minutes(120)))).toBe('breached');
  });

  it('keeps the breach visible after a late finish', () => {
    const breachedAt = new Date(start.getTime() + minutes(61));
    const completedAt = new Date(start.getTime() + minutes(200));

    // Finished inside the resolution window, but the response was missed: edge
    // Q60's flag has to survive completion.
    expect(state({ breachedAt, completedAt }, new Date(start.getTime() + minutes(300)))).toBe(
      'breached',
    );
  });
});

describe('restartForReopen', () => {
  it('makes a new resolution target and keeps the settled response result', () => {
    const respondedAt = new Date(start.getTime() + minutes(15));
    const completedAt = new Date(start.getTime() + minutes(200));
    const reopenedAt = new Date(start.getTime() + minutes(300));

    const reopened = restartForReopen(
      {
        ...clock({
          completedAt,
          responseMetAt: respondedAt,
        }),
        reopenCount: 0,
      },
      reopenedAt,
      policy,
      1,
    );
    expect(reopened.completedAt).toBeNull();
    expect(reopened.reopenCount).toBe(1);
    expect(reopened.pausedTotalSeconds).toBe(0);
    expect(reopened.pausedAt).toBeNull();

    // Same response result: the promise that was kept stays kept.
    expect(reopened.responseMetAt?.getTime()).toBe(respondedAt.getTime());
    expect(reopened.responseDueAt.getTime()).toBe(clock().responseDueAt.getTime());

    // New resolution target, from the reopen.
    expect(reopened.resolutionDueAt.getTime()).toBe(reopenedAt.getTime() + minutes(240));
  });
});
