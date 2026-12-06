import { claimProcessedJob, tenantPresentForWork, withTenant, withoutTenant } from '@fixflow/db';

import { deadLetterEntry, type DeadLetterSink } from './dead-letter.js';
import { jobPayloads, type JobPayload, type QueueName } from './queues.js';

import type { LogFn } from './logger.js';
import type { ErrorReporter } from './reporter.js';
import type { Database, Transaction } from '@fixflow/db';
import type { z } from 'zod';

/**
 * The processor contract and the loop every job goes through (P8-T1).
 *
 * The order of operations is the whole design, so it is stated once here and
 * relied on everywhere else:
 *
 *  1. **Validate.** A payload that does not parse can never succeed. Retrying a
 *     malformed job is three attempts spent to reach the same answer, so the job
 *     is parked in the dead-letter queue immediately and reported once.
 *  2. **Confirm the tenant still exists.** A tenant-scoped job whose organization
 *     has been purged has nothing left to act for, and the claim itself would fail
 *     on `processed_jobs.tenant_id`'s foreign key. That is a finished state, not a
 *     fault, so the job returns `orphaned` without claiming, retrying or parking.
 *  3. **Claim, then work, in one transaction.** The claim row and the side effect
 *     commit together or not at all. A retry after a crash either finds the claim
 *     (the work committed; do nothing) or does not (the work rolled back; do it
 *     again). This is why the claim cannot be a separate `insert` before the
 *     transaction: a claim that survives a crash without the work would make the
 *     job unretryable and the work permanently undone.
 *  4. **Fail loudly.** Anything thrown after the claim rolls the claim back and is
 *     rethrown, so BullMQ's own retry policy applies (exponential backoff, then
 *     the dead-letter path in `runtime.ts` for the final attempt).
 */

/** The fields of a BullMQ job this module reads. */
export interface JobEnvelope {
  /** BullMQ id. Also the idempotency key — absent means the job is unclaimable. */
  id?: string | undefined;
  /** The operation within the queue, e.g. `send`. */
  name: string;
  data: unknown;
  /** 0 on the first attempt. */
  attemptsMade: number;
}

/**
 * What happened to a job.
 *
 * `done` and `duplicate` are both successes — the distinction exists so a
 * duplicate is visible in the logs rather than indistinguishable from work that
 * actually ran, which is how double-send bugs hide.
 *
 * `orphaned` is the third success, and it is deliberately not called
 * `duplicate`: the work never ran, and no claim exists to prove it. It means the
 * tenant the job acts for was purged before the job got its turn. Planning
 * decisions for such a tenant are moot, and the state is final, so the job must
 * not be retried (the tenant will never come back) and must not be dead-lettered
 * (nothing is broken).
 */
export type JobOutcome = 'done' | 'duplicate' | 'orphaned' | 'dead-letter';

/** A payload that failed validation: a producer bug, never a transient fault. */
class InvalidJobPayloadError extends Error {
  readonly code = 'invalid_job_payload';

  constructor(
    readonly queue: QueueName,
    readonly jobId: string | undefined,
    readonly reason: string,
  ) {
    super(`job ${queue}/${jobId ?? '(no id)'} has an invalid payload: ${reason}`);
    this.name = 'InvalidJobPayloadError';
  }
}

/**
 * Reads `tenantId` out of a payload that did not validate.
 *
 * Deliberately looser than the schema — the string is kept only to attribute the
 * failure to a tenant in the dead-letter record, never used to open a transaction.
 */
export function readTenantId(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const value = (data as { tenantId?: unknown }).tenantId;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Flattens zod issues into one stable, greppable sentence. */
function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.join('.');
      return path === '' ? issue.message : `${path}: ${issue.message}`;
    })
    .join('; ');
}

/** A job with no id cannot be claimed, so it could never be made idempotent. */
class UnclaimableJobError extends Error {
  readonly code = 'unclaimable_job';

  constructor(readonly queue: QueueName) {
    super(`job on queue ${queue} has no id and cannot be claimed`);
    this.name = 'UnclaimableJobError';
  }
}

/** Everything a processor may touch, provided by the composition root. */
export interface ProcessorDeps {
  db: Database;
  deadLetter: DeadLetterSink;
  reporter: ErrorReporter;
  log: LogFn;
  /**
   * Claim implementation. Defaults to the database claim; replaced in tests that
   * exercise duplicate handling without a transaction.
   */
  claim?: (tx: Transaction, input: ClaimInput) => Promise<boolean>;
  /**
   * Tenant-existence check. Defaults to the database lookup that locks the row;
   * replaced in tests that run without Postgres.
   */
  tenantExists?: (tx: Transaction, tenantId: string) => Promise<boolean>;
}

interface ClaimInput {
  /** `null` only for global work (auth email): the claim is then tenantless. */
  tenantId: string | null;
  queue: string;
  jobId: string;
}

/** What a handler is given once the payload has been validated and claimed. */
export interface ProcessorHandleInput<Q extends QueueName> {
  payload: JobPayload<Q>;
  /** The open transaction — use it, never the pool, or isolation is bypassed. */
  tx: Transaction;
  jobId: string;
  /** 1-based attempt number, for logging. */
  attempt: number;
}

/**
 * A registered processor.
 *
 * The payload type is erased here on purpose. `defineProcessor` keeps it — the
 * handler it takes is typed against the queue's schema, so the schema and the
 * handler cannot drift apart — and the erasure stops there: the runtime holds a
 * heterogeneous list of processors, and a generic `ProcessorSpec<Q>` is invariant
 * in `Q`, which makes `ProcessorSpec<'cleanup'>` unassignable to
 * `ProcessorSpec<QueueName>`. `run` is only ever called after `runJob` has
 * validated the payload against this queue's schema, so the cast inside the
 * closure is checking a fact that has already been established.
 */
export interface WorkerProcessor {
  queue: QueueName;
  /** BullMQ job name this processor handles. */
  name: string;
  run: (input: ProcessorHandleInput<QueueName>) => Promise<void>;
}

/**
 * Declares a processor, inferring the payload type from the queue.
 *
 * Inside `handle`, `payload` is `JobPayload<Q>`: the schema in `contracts` is the
 * single source of truth, and misusing a field is a compile error here rather than
 * a dead letter in production.
 */
export function defineProcessor<Q extends QueueName>(config: {
  queue: Q;
  name: string;
  handle: (input: ProcessorHandleInput<Q>) => Promise<void>;
}): WorkerProcessor {
  return {
    queue: config.queue,
    name: config.name,
    run: (input) => config.handle(input as ProcessorHandleInput<Q>),
  };
}

/**
 * Runs one job.
 *
 * Returns rather than throws for the two cases that are final (invalid payload,
 * duplicate). Throws for anything else so the caller's retry policy decides —
 * this function never swallows a failure it does not understand.
 */
export async function runJob(
  spec: WorkerProcessor,
  job: JobEnvelope,
  deps: ProcessorDeps,
): Promise<JobOutcome> {
  if (job.id === undefined || job.id === '') {
    await park({ reason: 'job has no id', tenantId: readTenantId(job.data) });
    deps.reporter.report(new UnclaimableJobError(spec.queue), {
      queue: spec.queue,
      jobName: job.name,
      jobId: job.id,
    });
    return 'dead-letter';
  }

  const parsed = jobPayloads[spec.queue].safeParse(job.data);

  if (!parsed.success) {
    const reason = describeIssues(parsed.error);
    const tenantId = readTenantId(job.data);

    await park({ reason, tenantId });
    deps.reporter.report(new InvalidJobPayloadError(spec.queue, job.id, reason), {
      queue: spec.queue,
      jobName: job.name,
      jobId: job.id,
      ...(tenantId === null ? {} : { tenantId }),
      payload: job.data,
    });
    deps.log('job payload rejected; moved to dead-letter', {
      queue: spec.queue,
      jobId: job.id,
      tenantId,
      reason,
    });

    return 'dead-letter';
  }

  const payload = parsed.data as JobPayload<QueueName>;
  const tenantId = readTenantId(payload);
  const claim = deps.claim ?? claimProcessedJob;
  const tenantExists = deps.tenantExists ?? tenantPresentForWork;

  const work = async (tx: Transaction): Promise<JobOutcome> => {
    /**
     * A purged tenant is a finished job, not a failure (P13-T10).
     *
     * The check runs before the claim on purpose. The claim's own foreign key
     * would reject a tenant that is gone, and that rejection is indistinguishable
     * from a real database fault once it reaches BullMQ: three retries, an error
     * report, then a dead letter for work whose subject no longer exists. Asking
     * first turns it into one log line and a clean completion.
     */
    if (tenantId !== null && !(await tenantExists(tx, tenantId))) {
      deps.log('job skipped: its tenant no longer exists', {
        queue: spec.queue,
        jobId: job.id,
        tenantId,
      });
      return 'orphaned';
    }

    const claimed = await claim(tx, { tenantId, queue: spec.queue, jobId: job.id as string });

    if (!claimed) {
      deps.log('job already processed; skipping retry', {
        queue: spec.queue,
        jobId: job.id,
        tenantId,
      });
      return 'duplicate';
    }

    await spec.run({
      payload,
      tx,
      jobId: job.id as string,
      attempt: job.attemptsMade + 1,
    });

    return 'done';
  };

  try {
    // A null tenant is only reachable for the email queue, whose schema allows
    // it: auth mail is sent before the recipient belongs to an organization. The
    // claim is global in that case, and `withoutTenant` makes that explicit
    // instead of relying on an empty setting. Every other queue's schema
    // requires a tenant, so a missing one was already rejected above.
    return tenantId === null
      ? await withoutTenant(deps.db, work)
      : await withTenant(deps.db, tenantId, work);
  } catch (error) {
    // Reported once per attempt, but *not* dead-lettered: this may be transient,
    // and BullMQ's backoff is the retry. The final attempt is dead-lettered by the
    // worker's `failed` handler, which is the only place that knows the budget is
    // spent.
    deps.reporter.report(error, {
      queue: spec.queue,
      jobName: job.name,
      jobId: job.id,
      tenantId,
      attempt: job.attemptsMade + 1,
    });
    deps.log('job attempt failed', {
      queue: spec.queue,
      jobId: job.id,
      tenantId,
      attempt: job.attemptsMade + 1,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  async function park(input: { reason: string; tenantId: string | null }): Promise<void> {
    try {
      await deps.deadLetter.record(
        deadLetterEntry({
          job,
          queue: spec.queue,
          reason: input.reason,
          tenantId: input.tenantId,
        }),
      );
    } catch (error) {
      // The job is already unprocessable. Losing the record of *why* is bad, but
      // the alternative — throwing here — would look like a transient failure and
      // get the job retried into the same dead end.
      deps.log('failed to record a dead letter', {
        queue: spec.queue,
        jobId: job.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
