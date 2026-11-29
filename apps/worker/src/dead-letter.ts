import type { QueueName } from './queues.js';
import type { JobsOptions } from 'bullmq';

/**
 * The dead-letter queue (P8-T1).
 *
 * BullMQ retries a failing job and then forgets it, retaining it only for the
 * `removeOnFail` window. That is fine for a job whose failure was noise, and
 * wrong for the two cases that actually happen:
 *
 *  - a payload that can never succeed (no tenant, a template that no longer
 *    exists). Retrying it burns three attempts and a Sentry quota to arrive at
 *    the same answer.
 *  - a job whose owner needs to know it was dropped, because something the user
 *    did silently did not happen — the email that never arrived.
 *
 * Both land here instead, with the failure reason attached. The queue is inert:
 * nothing consumes `dead-letter` automatically. Replaying is a deliberate act,
 * because a poison job that is retried automatically is not a queue, it is a loop.
 */
export interface DeadLetterEntry {
  /** Queue the job arrived on. */
  queue: QueueName;
  /** The job's id — the same idempotency key the claim uses. */
  jobId: string;
  /** BullMQ job name, which is the queue's operation (`send`, `prune`, ...). */
  jobName: string;
  /**
   * Tenant the job acted for, when the payload revealed one.
   *
   * Null is meaningful: it is the signature of the corruption case above, and it
   * is what makes a dead-letter row triageable — "no tenant" is a producer bug,
   * "attempts exhausted" is an environment bug.
   */
  tenantId: string | null;
  /** Human-readable reason, stable enough to group by. */
  reason: string;
  /** The original payload, kept verbatim so a replay needs no reconstruction. */
  payload: unknown;
  /** How many attempts were made before it was given up on. */
  attemptsMade: number;
  failedAt: string;
}

/** Somewhere to put a job that will not run. */
export interface DeadLetterSink {
  record(entry: DeadLetterEntry): Promise<void>;
}

/**
 * Keeps entries in memory. Tests only — a process restart would lose the record,
 * which is the one property a dead-letter queue must not have.
 */
export class MemoryDeadLetterSink implements DeadLetterSink {
  readonly entries: DeadLetterEntry[] = [];

  async record(entry: DeadLetterEntry): Promise<void> {
    this.entries.push(entry);
  }

  /** Entries for one queue, oldest first. */
  forQueue(queue: QueueName): DeadLetterEntry[] {
    return this.entries.filter((entry) => entry.queue === queue);
  }
}

/**
 * The minimal shape of a BullMQ queue this module needs.
 *
 * Declared structurally so the sink can be tested without a Redis connection and
 * so BullMQ's own `Queue` is accepted as-is.
 */
export interface DeadLetterQueuePort {
  add(name: string, data: DeadLetterEntry, options?: JobsOptions): Promise<unknown>;
}

/** Writes dead letters into the `dead-letter` queue. */
export class BullMqDeadLetterSink implements DeadLetterSink {
  constructor(private readonly queue: DeadLetterQueuePort) {}

  async record(entry: DeadLetterEntry): Promise<void> {
    await this.queue.add(entry.queue, entry, {
      // Deterministic: recording the same job twice must not create two rows to
      // triage. Re-using the source job's id makes `add` an upsert.
      //
      // A dash, not a colon: BullMQ rejects a custom id containing `:` outright, and
      // every rejection here used to be swallowed by a `catch` at the call site — so
      // the dead-letter queue was silently never written.
      jobId: `${entry.queue}-${entry.jobId}`,
      // Keep dead letters far longer than ordinary failures: they are the only
      // trace of work that was never done.
      removeOnComplete: { age: 30 * 24 * 3_600, count: 10_000 },
    });
  }
}

/** Builds the entry for a job BullMQ has given up on. */
export function deadLetterEntry(input: {
  job: {
    id?: string | undefined;
    name: string;
    data: unknown;
    attemptsMade: number;
  };
  queue: QueueName;
  reason: string;
  tenantId: string | null;
  now?: Date;
}): DeadLetterEntry {
  return {
    queue: input.queue,
    jobId: input.job.id ?? 'unknown',
    jobName: input.job.name,
    tenantId: input.tenantId,
    reason: input.reason,
    payload: input.job.data,
    attemptsMade: input.job.attemptsMade,
    failedAt: (input.now ?? new Date()).toISOString(),
  };
}
