import {
  findOrphanInvoiceCandidates,
  pruneProcessedJobs,
  purgeDeletedAttachments,
  purgePendingAttachments,
  type Transaction,
} from '@fixflow/db';
import {
  PENDING_UPLOAD_TTL_MS,
  SOFT_DELETE_RETENTION_MS,
  invoicePdfObjectKey,
} from '@fixflow/shared';

import { defineProcessor, type WorkerProcessor } from '../processor.js';

import type { LogFn } from '../logger.js';

/** The two storage operations reconciliation needs; a full driver also fits. */
export interface CleanupStorage {
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}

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
  findOrphanInvoiceCandidates: (tx: Transaction, tenantId: string) => Promise<{ id: string }[]>;
}

export interface CleanupProcessorOptions {
  store?: CleanupStore;
  /** Object storage; absent disables the invoice-PDF reconciliation step. */
  storage?: CleanupStorage;
  now?: () => Date;
  log?: LogFn;
}

export function createCleanupProcessor(options: CleanupProcessorOptions = {}): WorkerProcessor {
  const store: CleanupStore = options.store ?? {
    pruneProcessedJobs,
    purgePendingAttachments,
    purgeDeletedAttachments,
    findOrphanInvoiceCandidates,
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

      /**
       * Reconcile the one object a transaction cannot cover (Q110): a crash after
       * the issue PDF is written and before the status commit leaves a draft row
       * with no key. The key is deterministic, so the object can be named from
       * the row; `exists` keeps a draft that never uploaded out of the delete.
       */
      let reclaimedPdfs = 0;
      if (options.storage !== undefined) {
        const drafts = await store.findOrphanInvoiceCandidates(tx, payload.tenantId);
        for (const draft of drafts) {
          const key = invoicePdfObjectKey(payload.tenantId, draft.id);
          if (await options.storage.exists(key)) {
            await options.storage.delete(key);
            reclaimedPdfs += 1;
          }
        }
      }

      // One line, not three: the sweep's result is only interesting when it did
      // something, and a line every run is how a log becomes unreadable.
      if (claims + orphans + purged + reclaimedPdfs > 0) {
        options.log?.('cleanup pass', {
          jobId,
          attempt,
          claims,
          orphanUploads: orphans,
          purgedMetadata: purged,
          reclaimedPdfs,
        });
      }
    },
  });
}
