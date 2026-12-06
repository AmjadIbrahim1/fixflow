import { lt, sql } from 'drizzle-orm';

import { rowsOf } from './rows.js';
import { processedJobs } from './schema/jobs.js';

import type { Transaction } from './tenant.js';

/** Identifies one job attempt, scoped to the tenant that owns the work. */
export interface JobClaim {
  /**
   * The tenant the job acts for, or `null` for a global job (auth email). A
   * tenant-scoped job must never be claimed with `null`: the partial unique index
   * would let it collide with another tenant's global job of the same id.
   */
  tenantId: string | null;
  /** BullMQ queue name, e.g. `email`. */
  queue: string;
  /** BullMQ job id — the idempotency key. */
  jobId: string;
}

/**
 * Atomically claims a job, returning `true` only to the attempt that owns it.
 *
 * Call this **inside** the transaction that performs the work (see the note on
 * `processed_jobs`). Returning `false` means an earlier attempt already
 * committed this job, and the caller must do nothing else — running the work
 * again is exactly the double-send this row prevents.
 *
 * `on conflict do nothing` rather than a pre-flight `select`: two workers can
 * dequeue the same job at the same moment (stalled-job recovery does this), and
 * a check-then-insert would let both pass the check. Only the unique index can
 * arbitrate, and it does so without raising.
 */
export async function claimProcessedJob(tx: Transaction, claim: JobClaim): Promise<boolean> {
  const inserted = await tx
    .insert(processedJobs)
    .values({
      tenantId: claim.tenantId,
      queueName: claim.queue,
      jobId: claim.jobId,
    })
    // No conflict target: there are two unique rules now (the tenant triple and
    // the partial global index), and a target naming only one of them would let
    // the other raise instead of being treated as "already claimed".
    .onConflictDoNothing()
    .returning({ id: processedJobs.id });

  return inserted.length > 0;
}

/**
 * Removes claim rows older than `cutoff`, for the cleanup job.
 *
 * A job id is only retried within BullMQ's retention window (hours), so a claim
 * older than that can never be consulted again and is dead weight. Returns how
 * many rows were removed so the caller can log a real number.
 */
export async function pruneProcessedJobs(tx: Transaction, cutoff: Date): Promise<number> {
  const deleted = await tx
    .delete(processedJobs)
    .where(lt(processedJobs.processedAt, cutoff))
    .returning({ id: processedJobs.id });

  return deleted.length;
}

/**
 * Answers whether the tenant a job acts for still exists, and locks its row until
 * the caller's transaction ends.
 *
 * **Why the job runner asks.** `processed_jobs.tenant_id` references
 * `organizations(id)` with `on delete cascade`, so claiming a job for a tenant
 * that has already been purged raises a foreign-key violation. That is not a
 * transient fault and it is not the job's fault: there is no tenant left to act
 * for, no retry can make one appear, and BullMQ would spend every attempt before
 * dead-lettering a job that could never have worked. `runJob` calls this before
 * the claim and treats a missing tenant as a finished, idempotent skip instead.
 *
 * **Why `for key share`.** Without the lock this would be a check-then-insert
 * race: the purge deletes the row between the check and the claim, and the claim
 * fails anyway. The key-share lock conflicts with that `delete`, so the purge
 * waits for this transaction to commit (or, if it already committed, this query
 * sees no row). Either way exactly one of the two answers is stable.
 *
 * The read runs inside a tenant transaction, so the `organizations` isolation
 * policy — `id = current_setting('app.current_tenant')` — admits the row, and a
 * job can only ever ask about its own tenant.
 */
export async function tenantPresentForWork(tx: Transaction, tenantId: string): Promise<boolean> {
  const result = await tx.execute(sql`
    select id from organizations where id = ${tenantId}::uuid for key share
  `);

  return rowsOf<{ id: string }>(result).length > 0;
}
