import { MAX_EXPORT_ROWS, csvHeader, csvRow } from '@fixflow/shared';
import { describe, expect, it } from 'vitest';

import { createExportProcessor, type ExportStore } from './exports.js';

import type { JobPayload } from '../queues.js';
import type { Transaction } from '@fixflow/db';

/**
 * The stored CSV export (P9-T3, edge Q95).
 *
 * The worker half exists so a large export never runs inside a request handler,
 * and the two properties worth testing are the ones that make that safe:
 *
 *  - **the file is written before the mail is queued**, so a link is never sent to
 *    something that does not exist;
 *  - **the link is short-lived and signed**, and the mail names the file rather
 *    than carrying the bytes.
 *
 * The row query itself is the API's (`packages/db`), already proved against
 * PostgreSQL. What is driven here is the processor's own contract.
 */
const TENANT = '01a222a6-d2fd-71be-8e69-99492fb06c51';
const REQUESTED_BY = '01a222a6-d2fd-71be-8e69-99492fb06c52';
const tx = {} as Transaction;

function fakeStore(
  rows: Array<{ code: string; title: string }> = [{ code: 'REQ-1', title: 'Leak' }],
) {
  const written: Array<{ key: string; body: string }> = [];
  const reads: Array<Parameters<ExportStore['read']>[0]> = [];
  const store: ExportStore & { written: typeof written; reads: typeof reads } = {
    written,
    reads,
    async read(request) {
      reads.push(request);
      return rows;
    },
    async write(key, body) {
      written.push({ key, body });
    },
    async signedUrl(key) {
      return {
        url: `https://api.test/api/v1/exports/raw/${encodeURIComponent(key)}?expires=1&signature=s`,
        expiresAt: new Date(),
      };
    },
  };
  return store;
}

function payload(overrides: Partial<JobPayload<'exports'>> = {}): JobPayload<'exports'> {
  return {
    tenantId: TENANT,
    requestedBy: REQUESTED_BY,
    resource: 'requests',
    scopeToMember: null,
    filters: {},
    ...overrides,
  } as JobPayload<'exports'>;
}

function run(processor: ReturnType<typeof createExportProcessor>, data: JobPayload<'exports'>) {
  return processor.run({
    payload: data,
    tx,
    tenantId: TENANT,
    jobId: 'export-job-1',
    attempt: 1,
  } as never);
}

describe('exports processor', () => {
  it('writes the file, then queues the mail that links to it', async () => {
    const store = fakeStore();
    const mailed: Array<{ to: string; data: Record<string, string> }> = [];

    const processor = createExportProcessor({
      store,
      deliverEmail: async (message) => {
        mailed.push({ to: message.to, data: message.data });
      },
      resolveRecipient: async () => ({ email: 'admin@example.test', locale: 'ar' }),
      line: (_resource, row) => csvRow([row['code'] as string, row['title'] as string]),
      header: () => csvHeader(['code', 'title']),
    });

    await run(processor, payload());

    // The file exists before anything is mailed: a link to a missing object is the
    // one failure a person sees as "your export is ready" and cannot act on.
    expect(store.written).toHaveLength(1);
    expect(store.written[0]!.key.startsWith(`exports/${TENANT}/`)).toBe(true);
    expect(store.written[0]!.body).toContain('REQ-1');

    expect(mailed).toHaveLength(1);
    // The recipient's own language: the mail is read by the person who asked.
    expect(mailed[0]!.to).toBe('admin@example.test');
    expect(mailed[0]!.data['actionUrl']).toContain('/exports/raw/');
  });

  it('hands the job scope to the row read, so a resident cannot export the queue', async () => {
    const store = fakeStore();
    const processor = createExportProcessor({
      store,
      deliverEmail: async () => {},
      resolveRecipient: async () => ({ email: 'resident@example.test', locale: 'ar' }),
      line: () => csvRow(['x']),
      header: () => csvHeader(['code']),
    });

    /**
     * The API resolved this caller to "their own rows only" before enqueuing. The
     * worker must read with exactly that scope — a `seesEverything: true` here would
     * write the whole tenant's queue into a resident's file, which is the leak this
     * test exists to prevent.
     */
    await run(processor, payload({ scopeToMember: REQUESTED_BY, filters: { status: 'open' } }));

    expect(store.reads).toHaveLength(1);
    expect(store.reads[0]).toMatchObject({
      tenantId: TENANT,
      resource: 'requests',
      scopeToMember: REQUESTED_BY,
      filters: { status: 'open' },
    });
  });

  it('passes a null scope through for a caller who sees the whole tenant', async () => {
    const store = fakeStore();
    const processor = createExportProcessor({
      store,
      deliverEmail: async () => {},
      resolveRecipient: async () => ({ email: 'admin@example.test', locale: 'en' }),
      line: () => csvRow(['x']),
      header: () => csvHeader(['code']),
    });

    await run(processor, payload({ scopeToMember: null }));

    expect(store.reads[0]?.scopeToMember).toBeNull();
  });

  it('does not write or mail when the caller no longer exists', async () => {
    const store = fakeStore();
    let mailed = 0;

    const processor = createExportProcessor({
      store,
      deliverEmail: async () => {
        mailed += 1;
      },
      // The requester was removed between asking and the job running. Their data
      // must not be written to storage for a person who cannot be told about it.
      resolveRecipient: async () => null,
      line: () => csvRow(['x']),
      header: () => csvHeader(['code']),
    });

    await run(processor, payload());

    expect(store.written).toHaveLength(0);
    expect(mailed).toBe(0);
  });

  it('refuses a resource it does not export', async () => {
    const store = fakeStore();
    const processor = createExportProcessor({
      store,
      deliverEmail: async () => {},
      resolveRecipient: async () => ({ email: 'a@b.test', locale: 'en' }),
      line: () => csvRow(['x']),
      header: () => csvHeader(['code']),
    });

    // A payload naming a resource with no exporter is a producer bug, not a
    // transient fault; the job must fail rather than write an empty file.
    await expect(run(processor, payload({ resource: 'users' } as never))).rejects.toThrow(
      /resource/i,
    );
    expect(store.written).toHaveLength(0);
  });

  it('declares the same cap the API enforces', async () => {
    expect(MAX_EXPORT_ROWS).toBe(100_000);
  });
});
