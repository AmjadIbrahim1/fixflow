import { invoicePdfObjectKey } from '@fixflow/shared';
import { describe, expect, it } from 'vitest';

import { createCleanupProcessor, type CleanupStorage, type CleanupStore } from './cleanup.js';

import type { JobPayload } from '../queues.js';
import type { Transaction } from '@fixflow/db';

/**
 * The retention sweep's clocks (P8-T6).
 *
 * The numbers are the contract: a pending upload lives a day, soft-deleted
 * metadata lives a month, and job claims live as long as the caller says (the
 * queue's retention window). Driving them through an injected clock is the only
 * way to assert "24 hours" without waiting 24 hours — and the integration test
 * beside this one proves the SQL actually spares an attached image.
 */

const NOW = new Date('2026-11-30T12:00:00.000Z');
const TENANT = '01a222a6-d2fd-71be-8e69-99492fb06c51';
const tx = {} as Transaction;

const DAY = 24 * 60 * 60_000;

function fakeStore(): CleanupStore & {
  cutoffs: Array<{ kind: string; at: Date; tenantId?: string }>;
} {
  const cutoffs: Array<{ kind: string; at: Date; tenantId?: string }> = [];
  return {
    cutoffs,
    async pruneProcessedJobs(_tx, cutoff) {
      cutoffs.push({ kind: 'claims', at: cutoff });
      return 0;
    },
    async purgePendingAttachments(_tx, tenantId, cutoff) {
      cutoffs.push({ kind: 'pending', at: cutoff, tenantId });
      return 0;
    },
    async purgeDeletedAttachments(_tx, tenantId, cutoff) {
      cutoffs.push({ kind: 'deleted', at: cutoff, tenantId });
      return 0;
    },
    async findOrphanInvoiceCandidates() {
      return [];
    },
  };
}

function run(
  processor: ReturnType<typeof createCleanupProcessor>,
  payload: JobPayload<'cleanup'>,
): Promise<void> {
  return processor.run({ payload, tx, jobId: 'cleanup-1', attempt: 1 });
}

describe('createCleanupProcessor', () => {
  it('uses one day for orphan uploads and thirty days for deleted metadata', async () => {
    const store = fakeStore();
    const processor = createCleanupProcessor({ store, now: () => NOW });

    await run(processor, { tenantId: TENANT, retentionDays: 30 });

    expect(store.cutoffs).toEqual([
      { kind: 'claims', at: new Date(NOW.getTime() - 30 * DAY) },
      { kind: 'pending', at: new Date(NOW.getTime() - DAY), tenantId: TENANT },
      { kind: 'deleted', at: new Date(NOW.getTime() - 30 * DAY), tenantId: TENANT },
    ]);
  });

  it('honours the job’s retention window instead of hard-coding it', async () => {
    const store = fakeStore();
    const processor = createCleanupProcessor({ store, now: () => NOW });

    await run(processor, { tenantId: TENANT, retentionDays: 7 });

    expect(store.cutoffs[0]?.at).toEqual(new Date(NOW.getTime() - 7 * DAY));
  });

  it('logs only a pass that removed something', async () => {
    const messages: string[] = [];
    const quiet = createCleanupProcessor({
      store: fakeStore(),
      now: () => NOW,
      log: (message) => messages.push(message),
    });
    await run(quiet, { tenantId: TENANT, retentionDays: 30 });
    expect(messages).toEqual([]);

    const busy: CleanupStore = {
      ...fakeStore(),
      async purgePendingAttachments() {
        return 3;
      },
    };
    const loud = createCleanupProcessor({
      store: busy,
      now: () => NOW,
      log: (message) => messages.push(message),
    });
    await run(loud, { tenantId: TENANT, retentionDays: 30 });
    expect(messages).toEqual(['cleanup pass']);
  });

  it('deletes only the draft invoice PDFs that actually exist', async () => {
    const draftWithBytes = '11111111-1111-7111-8111-111111111111';
    const draftWithoutBytes = '22222222-2222-7222-8222-222222222222';
    const store: CleanupStore = {
      ...fakeStore(),
      async findOrphanInvoiceCandidates() {
        return [{ id: draftWithBytes }, { id: draftWithoutBytes }];
      },
    };
    const objects = new Map<string, Uint8Array>([
      [invoicePdfObjectKey(TENANT, draftWithBytes), new Uint8Array([1])],
    ]);
    const deleted: string[] = [];
    const storage: CleanupStorage = {
      async exists(key) {
        return objects.has(key);
      },
      async delete(key) {
        deleted.push(key);
        objects.delete(key);
      },
    };

    const processor = createCleanupProcessor({ store, storage, now: () => NOW });
    await run(processor, { tenantId: TENANT, retentionDays: 30 });

    // The draft that never uploaded has no object and must not reach delete.
    expect(deleted).toEqual([invoicePdfObjectKey(TENANT, draftWithBytes)]);
  });

  it('does not reclaim PDFs when no storage driver is configured', async () => {
    let asked = false;
    const store: CleanupStore = {
      ...fakeStore(),
      async findOrphanInvoiceCandidates() {
        asked = true;
        return [];
      },
    };

    const processor = createCleanupProcessor({ store, now: () => NOW });
    await run(processor, { tenantId: TENANT, retentionDays: 30 });

    expect(asked).toBe(false);
  });
});
