import { pruneProcessedJobs } from '@fixflow/db';

import { defineProcessor } from '../processor.js';

/**
 * Retention sweep (P8-T1).
 *
 * Deletes job claims that can no longer be consulted: a BullMQ job is only
 * redelivered within its retention window (hours), so a claim older than that
 * can never be matched again and is pure growth.
 *
 * It also, deliberately, does not delete anything newer than the retention window
 * — the `processedAt < cutoff` predicate is the entire safety argument. A sweep
 * that was too eager would re-open the double-send window it exists to bound.
 *
 * Runs inside the tenant transaction like every processor, so the predicate is
 * scoped by row-level security as well.
 */
export const cleanupProcessor = defineProcessor({
  queue: 'cleanup',
  name: 'prune',
  async handle({ payload, tx, jobId, attempt }) {
    const cutoff = new Date(Date.now() - payload.retentionDays * 24 * 60 * 60 * 1_000);
    const removed = await pruneProcessedJobs(tx, cutoff);

    // The transaction's log line is the worker's only record of the sweep: the
    // job's return value is not surfaced anywhere.
    if (removed > 0) {
      console.warn(
        `[worker] cleanup/${jobId} (attempt ${attempt}) pruned ${removed} claims older than ${cutoff.toISOString()}`,
      );
    }
  },
});
