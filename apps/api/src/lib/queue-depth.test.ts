import { DEAD_LETTER_QUEUE, QUEUE_NAMES } from '@fixflow/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createQueueDepthSource,
  measurableQueues,
  measureQueueBacklog,
  type QueueCounts,
  type QueueCountsReader,
  type QueueDepthSource,
} from './queue-depth.js';

/** Builds a source from a per-queue table; a missing entry rejects. */
function sourceOf(table: Record<string, QueueCounts | Error>): QueueDepthSource {
  return {
    async counts(name) {
      const entry = table[name];
      if (entry === undefined) throw new Error(`unknown queue ${name}`);
      if (entry instanceof Error) throw entry;
      return entry;
    },
  };
}

const idle: QueueCounts = { waiting: 0, delayed: 0, active: 0, failed: 0 };

describe('measurableQueues', () => {
  it('measures every declared queue and the dead-letter box', () => {
    const queues = measurableQueues();

    expect(queues).toEqual(expect.arrayContaining([...QUEUE_NAMES, DEAD_LETTER_QUEUE]));
    expect(new Set(queues).size).toBe(queues.length);
  });
});

describe('measureQueueBacklog', () => {
  it('sums waiting and delayed, and ignores active work', async () => {
    const report = await measureQueueBacklog(
      sourceOf({
        ...Object.fromEntries(QUEUE_NAMES.map((name) => [name, idle])),
        [DEAD_LETTER_QUEUE]: idle,
        email: { waiting: 12, delayed: 3, active: 40, failed: 2 },
      }),
      500,
    );

    expect(report.status).toBe('ok');
    expect(report.totalBacklog).toBe(15);
    // 40 jobs in progress is a busy worker, not a backlog: an alert that fires
    // on it would page somebody during normal operation.
    expect(report.queues['email']?.active).toBe(40);
    expect(report.queues['email']?.backlog).toBe(15);
    expect(report.unreadable).toEqual([]);
  });

  it('counts the dead-letter queue, because a growing one is an incident', async () => {
    const report = await measureQueueBacklog(
      sourceOf({
        ...Object.fromEntries(QUEUE_NAMES.map((name) => [name, idle])),
        [DEAD_LETTER_QUEUE]: { waiting: 7, delayed: 0, active: 0, failed: 0 },
      }),
      5,
    );

    expect(report.status).toBe('backlogged');
    expect(report.totalBacklog).toBe(7);
  });

  it('is healthy exactly at the threshold and backlogged above it', async () => {
    const atThreshold = await measureQueueBacklog(
      sourceOf({
        ...Object.fromEntries(QUEUE_NAMES.map((name) => [name, idle])),
        [DEAD_LETTER_QUEUE]: idle,
        exports: { waiting: 10, delayed: 0, active: 0, failed: 0 },
      }),
      10,
    );
    expect(atThreshold.status).toBe('ok');

    const above = await measureQueueBacklog(
      sourceOf({
        ...Object.fromEntries(QUEUE_NAMES.map((name) => [name, idle])),
        [DEAD_LETTER_QUEUE]: idle,
        exports: { waiting: 11, delayed: 0, active: 0, failed: 0 },
      }),
      10,
    );
    expect(above.status).toBe('backlogged');
  });

  it('reports an unreadable queue as unavailable instead of a healthy zero', async () => {
    const report = await measureQueueBacklog(
      sourceOf({
        ...Object.fromEntries(QUEUE_NAMES.map((name) => [name, idle])),
        [DEAD_LETTER_QUEUE]: idle,
        email: new Error('redis down'),
      }),
      500,
    );

    // Zero would be a lie: the queue was never read.
    expect(report.status).toBe('unavailable');
    expect(report.unreadable).toEqual(['email']);
    expect(report.queues['email']).toBeUndefined();
    // The queues that did answer are still reported, so one bad read does not
    // hide the rest of the picture.
    expect(report.queues['cleanup']).toEqual({ ...idle, backlog: 0 });
  });

  it('clamps a negative count from a non-BullMQ source', async () => {
    const report = await measureQueueBacklog(
      sourceOf({
        ...Object.fromEntries(QUEUE_NAMES.map((name) => [name, idle])),
        [DEAD_LETTER_QUEUE]: idle,
        reminders: { waiting: -5, delayed: -1, active: -2, failed: -3 },
      }),
      0,
    );

    expect(report.queues['reminders']).toEqual({
      waiting: 0,
      delayed: 0,
      active: 0,
      failed: 0,
      backlog: 0,
    });
  });
});

describe('createQueueDepthSource', () => {
  it('opens each queue once and maps a partial answer to zeros', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn((): QueueCountsReader => ({
      getJobCounts: () => Promise.resolve({ waiting: 4 }),
      close,
    }));

    const { source } = createQueueDepthSource(open);

    await source.counts('email');
    await source.counts('email');
    const counts = await source.counts('cleanup');

    // One reader per queue: a probe every ten seconds must not leak a handle.
    expect(open).toHaveBeenCalledTimes(2);
    expect(counts).toEqual({ waiting: 4, delayed: 0, active: 0, failed: 0 });
  });

  it('closes every queue it opened, and reopens after a close', async () => {
    const closed: string[] = [];
    const open = vi.fn((name: string): QueueCountsReader => ({
      getJobCounts: () => Promise.resolve({ waiting: 0 }),
      close: async () => {
        closed.push(name);
      },
    }));

    const depth = createQueueDepthSource(open);
    await depth.source.counts('email');
    await depth.source.counts('exports');
    await depth.close();

    expect(closed).toEqual(['email', 'exports']);

    // The cache is empty after a close, so a later measurement opens a fresh
    // reader rather than reusing a closed one.
    await depth.source.counts('email');
    expect(open).toHaveBeenCalledTimes(3);

    await depth.close();
    expect(closed).toEqual(['email', 'exports', 'email']);
  });
});
