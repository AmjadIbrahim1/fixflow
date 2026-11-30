import {
  pruneProcessedJobs,
  purgeDeletedAttachments,
  purgePendingAttachments,
  type Transaction,
} from '@fixflow/db';
import { PENDING_UPLOAD_TTL_MS, SOFT_DELETE_RETENTION_MS } from '@fixflow/shared';

import { defineProcessor, type WorkerProcessor } from '../processor.js';

import type { LogFn } from '../logger.js';

/**
 * Retention sweep (P8-T1, extended in P8-T6).
 *
 * Three clocks, one job:
 *
 *  - **Job claims** older than the queue's retention window can never be matched
 *    again, so they are pure growth. The `processed_at < cutoff` predicate is the
 *    entire safety argument: a sweep that was too eager would reopen the
 *    double-send window it exists to bound.
 *  - **Pending uploads** past their TTL are authorizations nobody used. The table
 *    constraint makes `pending` and "attached to a request" mutually exclusive, so
 *    the predicate cannot reach a photo that is on a request — which is asserted
 *    by an integration test rather than assumed.
 *  - **Soft-deleted attachment metadata** past the retention window is history
 *    nobody may ask about any more (edge Q70).
 *
 * The store is a seam so the cutoffs can be asserted with a clock the test owns:
 * "24 hours" and "30 days" are numbers a test should be able to check without
 * waiting for them.
 */
export interface CleanupStore {
  pruneProcessedJobs: (tx: Transaction, cutoff: Date) => Promise<number>;
  purgePendingAttachments: (tx: Transaction, tenantId: string, cutoff: Date) => Promise<number>;
  purgeDeletedAttachments: (tx: Transaction, tenantId: string, cutoff: Date) => Promise<number>;
}

export interface CleanupProcessorOptions {
  store?: CleanupStore;
  now?: () => Date;
  log?: LogFn;
}

export function createCleanupProcessor(options: CleanupProcessorOptions = {}): WorkerProcessor {
  const store: CleanupStore = options.store ?? {
    pruneProcessedJobs,
    purgePendingAttachments,
    purgeDeletedAttachments,
  };
  const now = options.now ?? (() => new Date());

  return defineProcessor({
    queue: 'cleanup',
    name: 'prune',
    async handle({ payload, tx, jobId, attempt }) {
      const at = now();

      const retentionCutoff = new Date(at.getTime() - payload.retentionDays * 24 * 60 * 60_000);
      const claims = await store.pruneProcessedJobs(tx, retentionCutoff);

      const orphanCutoff = new Date(at.getTime() - PENDING_UPLOAD_TTL_MS);
      const orphans = await store.purgePendingAttachments(tx, payload.tenantId, orphanCutoff);

      const deletedCutoff = new Date(at.getTime() - SOFT_DELETE_RETENTION_MS);
      const purged = await store.purgeDeletedAttachments(tx, payload.tenantId, deletedCutoff);

      // One line, not three: the sweep's result is only interesting when it did
      // something, and a line every run is how a log becomes unreadable.
      if (claims + orphans + purged > 0) {
        options.log?.('cleanup pass', {
          jobId,
          attempt,
          claims,
          orphanUploads: orphans,
          purgedMetadata: purged,
        });
      }
    },
  });
}

/** The default wiring: the database store, the wall clock, no logger override. */
export const cleanupProcessor = createCleanupProcessor();
