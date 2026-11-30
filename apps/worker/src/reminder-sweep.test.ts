import { describe, expect, it } from 'vitest';

import { reminderJobId, runReminderSweep } from './reminder-sweep.js';

import type { ReminderTarget } from '@fixflow/db';
/**
 * The reminder sweep (P8-T6).
 *
 * It decides who to look at and nothing else. The assertions that matter are the
 * job ids: deterministic, one per target per day, and stable across two sweeps —
 * because the second sweep is the normal case, and a new id every five minutes
 * would be a queue full of identical work.
 */

const NOW = new Date('2026-11-30T12:00:00.000Z');

const workOrder: ReminderTarget = {
  tenantId: '01a222a6-d2fd-71be-8e69-99492fb06c51',
  kind: 'work_order',
  workOrderId: '01a222b0-1111-7222-8333-444455556666',
  requestId: '01a222b0-aaaa-7bbb-8ccc-dddddeeeefff',
};

const resolution: ReminderTarget = {
  tenantId: '01a222a6-d2fd-71be-8e69-99492fb06c51',
  kind: 'resolution',
  workOrderId: null,
  requestId: '01a222b0-aaaa-7bbb-8ccc-dddddeeeefff',
};

describe('runReminderSweep', () => {
  it('queues one job per target with an id that is stable inside the hour', async () => {
    const ids: string[] = [];
    const sweep = () =>
      runReminderSweep({
        findTargets: async () => [workOrder, resolution],
        enqueue: async (_target, jobId) => {
          ids.push(jobId);
        },
        now: () => NOW,
      });

    const first = await sweep();
    const second = await sweep();

    expect(first).toEqual({ targets: 2, queued: 2 });
    expect(second).toEqual(first);
    expect(ids).toHaveLength(4);
    // Two sweeps in the same hour, the same two ids: BullMQ refuses the
    // duplicate, so one job runs for that hour.
    expect(ids[0]).toBe(ids[2]);
    expect(ids[1]).toBe(ids[3]);
    expect(ids[0]).toBe(`remind-wo-${workOrder.workOrderId}-2026-11-30T12`);
    expect(ids[1]).toBe(`remind-req-${resolution.requestId}-2026-11-30T12`);
  });

  it('uses a new id in the next hour, so the second reminder stage is reachable', async () => {
    const ids: string[] = [];
    const enqueue = async (_target: ReminderTarget, jobId: string) => {
      ids.push(jobId);
    };

    await runReminderSweep({
      findTargets: async () => [workOrder],
      enqueue,
      now: () => NOW,
    });
    await runReminderSweep({
      findTargets: async () => [workOrder],
      enqueue,
      // One hour later: the job ledger's claim is per id, so the next hour must
      // be a different id or an escalation could never be seen on the same day.
      now: () => new Date(NOW.getTime() + 60 * 60_000),
    });

    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).toContain('2026-11-30T13');
  });

  it('does nothing, and says nothing, on the common empty pass', async () => {
    const messages: string[] = [];
    const result = await runReminderSweep({
      findTargets: async () => [],
      enqueue: async () => {
        throw new Error('nothing should be queued');
      },
      now: () => NOW,
      log: (message) => messages.push(message),
    });

    expect(result).toEqual({ targets: 0, queued: 0 });
    expect(messages).toEqual([]);
  });

  it('derives a job id from whichever id the target carries', () => {
    expect(reminderJobId(workOrder, NOW)).toContain('remind-wo-');
    expect(reminderJobId(resolution, NOW)).toContain('remind-req-');
  });
});
