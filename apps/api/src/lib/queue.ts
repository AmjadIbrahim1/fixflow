import { jobOptions, jobPayloads, parseJobPayload } from '@fixflow/contracts';
import { Queue } from 'bullmq';

import type { JobPayload, QueueName } from '@fixflow/contracts';
import type { ConnectionOptions } from 'bullmq';

/**
 * Queue producer (P8-T1).
 *
 * The API's side of the queue: validate, then `add`. Nothing here renders, sends,
 * or waits — a request handler that awaited SMTP would make the login endpoint as
 * slow and as fragile as the mail server.
 *
 * Job ids are supplied by the caller and are what makes a job idempotent: the
 * consumer's claim is keyed on `(tenant, queue, jobId)`, so enqueueing the same
 * id twice runs the work once. A caller that has a natural key for the effect
 * (a membership id, a request id) should pass it, and one that does not should let
 * BullMQ generate one.
 */
export interface EnqueueOptions {
  /**
   * Stable id for the effect. Re-enqueueing the same id is a no-op after the first
   * run, and is *not* deduplicated before then — two `add` calls in flight can
   * still both be consumed, and the claim decides.
   */
  jobId?: string;
  /** Overrides the queue default. Rarely wanted. */
  delayMs?: number;
}

export interface JobQueue {
  enqueue<Q extends QueueName>(
    queue: Q,
    payload: JobPayload<Q>,
    options?: EnqueueOptions,
  ): Promise<string>;
  close(): Promise<void>;
}

/**
 * BullMQ `Queue` is one class per queue, and a producer that creates one per
 * enqueue leaks connections. They are created once, on demand, and reused.
 */
export function createJobQueue(connection: ConnectionOptions): JobQueue {
  const queues = new Map<QueueName, Queue>();

  const queueFor = (name: QueueName): Queue => {
    const existing = queues.get(name);
    if (existing !== undefined) return existing;

    // `defaultJobOptions` is where the retry policy actually takes effect: BullMQ
    // stores `attempts` on the job when it is added, so a table that lived only in
    // the consumer package was never read and every job got one attempt.
    const queue = new Queue(name, { connection, defaultJobOptions: jobOptions[name] });
    queues.set(name, queue);
    return queue;
  };

  return {
    async enqueue(queue, payload, options) {
      // Parse here so a bad payload fails in the caller's request rather than in a
      // worker three minutes later, where the only trace is a dead-letter row that
      // names a job nobody can connect to anything.
      const validated = parseJobPayload(queue, payload);

      const job = await queueFor(queue).add(
        // The job name is the operation, which is also how the processor is keyed.
        queue === 'email' ? 'send' : queue === 'cleanup' ? 'prune' : queue,
        validated,
        {
          ...(options?.jobId === undefined ? {} : { jobId: options.jobId }),
          ...(options?.delayMs === undefined ? {} : { delay: options.delayMs }),
        },
      );

      return job.id ?? '';
    },

    async close() {
      await Promise.all([...queues.values()].map((queue) => queue.close()));
      queues.clear();
    },
  };
}

/** The payload schemas, re-exported so callers can build a payload with types. */
export { jobPayloads };
