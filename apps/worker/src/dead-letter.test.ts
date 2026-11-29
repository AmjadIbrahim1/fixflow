import { describe, expect, it } from 'vitest';

import { BullMqDeadLetterSink, MemoryDeadLetterSink, deadLetterEntry } from './dead-letter.js';

import type { DeadLetterQueuePort } from './dead-letter.js';

/**
 * The dead-letter sink (P8-T1).
 *
 * The bug this file exists for: the sink built its job id as `queue:job`, and
 * BullMQ rejects any custom id containing `:`. Every `record` therefore threw, and
 * both call sites caught the throw and logged "failed to record a dead letter" — so
 * work that was never done left no trace anywhere. A fake queue that enforces the
 * real rule is what makes that visible.
 */

/** Mirrors BullMQ's `Job` constructor: a custom id may not contain a colon. */
class StrictQueue implements DeadLetterQueuePort {
  readonly added: { name: string; jobId: string; data: unknown }[] = [];

  async add(name: string, data: unknown, options?: { jobId?: string }): Promise<unknown> {
    const jobId = options?.jobId ?? '';
    if (jobId.includes(':')) throw new Error('Custom Id cannot contain :');
    this.added.push({ name, jobId, data });
    return { id: jobId };
  }
}

const entry = deadLetterEntry({
  job: { id: 'job-42', name: 'send', data: { to: 'a@b.test' }, attemptsMade: 5 },
  queue: 'email',
  reason: 'smtp timeout',
  tenantId: null,
});

describe('BullMqDeadLetterSink', () => {
  it('records an entry on a queue that refuses a colon in the job id', async () => {
    const queue = new StrictQueue();
    const sink = new BullMqDeadLetterSink(queue);

    await expect(sink.record(entry)).resolves.toBeUndefined();
    expect(queue.added).toHaveLength(1);
    expect(queue.added[0]?.jobId).toBe('email-job-42');
    expect(queue.added[0]?.name).toBe('email');
  });

  it('derives the same id twice, so a repeated failure does not duplicate the row', async () => {
    const queue = new StrictQueue();
    const sink = new BullMqDeadLetterSink(queue);

    await sink.record(entry);
    await sink.record(entry);

    expect(queue.added.map((row) => row.jobId)).toEqual(['email-job-42', 'email-job-42']);
  });
});

describe('deadLetterEntry', () => {
  it('names the tenant, the queue and the reason without inventing one', () => {
    expect(entry).toMatchObject({
      queue: 'email',
      jobId: 'job-42',
      jobName: 'send',
      reason: 'smtp timeout',
      tenantId: null,
    });
    expect(entry.failedAt).toBeTypeOf('string');
  });

  it('keeps a missing job id visible as a value rather than blank', () => {
    const unknown = deadLetterEntry({
      job: { name: 'send', data: {}, attemptsMade: 1 },
      queue: 'email',
      reason: 'job has no id',
      tenantId: null,
    });

    expect(unknown.jobId).toBe('unknown');
  });
});

describe('MemoryDeadLetterSink', () => {
  it('filters by queue and keeps insertion order', () => {
    const sink = new MemoryDeadLetterSink();
    sink.entries.push(entry, { ...entry, queue: 'cleanup', jobId: 'c1' });

    expect(sink.forQueue('email').map((row) => row.jobId)).toEqual(['job-42']);
    expect(sink.forQueue('cleanup').map((row) => row.jobId)).toEqual(['c1']);
  });
});
