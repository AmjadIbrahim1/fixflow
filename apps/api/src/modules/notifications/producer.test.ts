import { describe, expect, it, vi } from 'vitest';

import { createNotificationScheduler, DEFAULT_BATCH_WINDOW_MS } from './producer.js';

import type { JobQueue } from '../../lib/queue.js';

/**
 * The email batcher (P8-T3, edge Q76).
 *
 * The plan's assertion is "rapid changes on one request produce one batched email
 * but N in-app rows". The N rows are the transaction's business (asserted in
 * `notifications.integration.test.ts`); the *one* email is this file's: BullMQ
 * collapses `add` calls that share a job id, so the producer's only job is to
 * derive the same id for every event inside one window.
 */
function fakeQueue() {
  const enqueue = vi.fn().mockResolvedValue('job-1');
  return { queue: { enqueue, close: vi.fn() } as unknown as JobQueue, enqueue };
}

describe('createNotificationScheduler', () => {
  it('gives five changes in one window the same job id', async () => {
    const { queue, enqueue } = fakeQueue();
    const at = new Date('2026-11-30T10:00:00.000Z');
    const scheduler = createNotificationScheduler({
      queue,
      windowMs: 60_000,
      now: () => at,
    });

    for (let index = 0; index < 5; index += 1) {
      await scheduler.schedule('tenant-1', 'request-1');
    }

    const ids = enqueue.mock.calls.map((call) => (call[2] as { jobId: string }).jobId);
    expect(new Set(ids).size).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(5);
  });

  it('uses a different job id for a different request, tenant, or window', async () => {
    const at = new Date('2026-11-30T10:00:00.000Z');
    let now = at;
    const { queue, enqueue } = fakeQueue();
    const scheduler = createNotificationScheduler({ queue, windowMs: 60_000, now: () => now });

    await scheduler.schedule('tenant-1', 'request-1');
    await scheduler.schedule('tenant-1', 'request-2');
    await scheduler.schedule('tenant-2', 'request-1');
    now = new Date(at.getTime() + 60_000);
    await scheduler.schedule('tenant-1', 'request-1');

    const ids = enqueue.mock.calls.map((call) => (call[2] as { jobId: string }).jobId);
    expect(new Set(ids).size).toBe(4);
  });

  it('never puts a colon in the job id, which BullMQ rejects', async () => {
    const { queue, enqueue } = fakeQueue();
    // The dead-letter sink shipped this exact bug once: the id was built with `:`
    // and every write threw while the call site swallowed it.
    await createNotificationScheduler({ queue }).schedule(
      '0193f2a4-6f5e-7c3d-9a10-2b3c4d5e6f70',
      '0193f2a4-6f5e-7c3d-9a10-2b3c4d5e6f71',
    );

    const id = (enqueue.mock.calls[0]?.[2] as { jobId: string }).jobId;
    expect(id).not.toContain(':');
    expect(id.startsWith('notify-')).toBe(true);
  });

  it('delays the job by the window, so the burst is already in the table', async () => {
    const { queue, enqueue } = fakeQueue();
    const scheduler = createNotificationScheduler({ queue });
    await scheduler.schedule('tenant-1', 'request-1');

    const options = enqueue.mock.calls[0]?.[2] as { delayMs: number };
    expect(options.delayMs).toBe(DEFAULT_BATCH_WINDOW_MS);
  });

  it('enqueues the request-scoped payload the worker reads', async () => {
    const { queue, enqueue } = fakeQueue();
    await createNotificationScheduler({ queue }).schedule('tenant-1', 'request-1');

    const [queueName, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>];
    expect(queueName).toBe('notifications');
    expect(payload).toEqual({ tenantId: 'tenant-1', requestId: 'request-1' });
  });

  it('does nothing in sandbox mode', async () => {
    const { queue, enqueue } = fakeQueue();
    await createNotificationScheduler({ queue, disabled: true }).schedule('t', 'r');

    expect(enqueue).not.toHaveBeenCalled();
  });
});
