import { describe, expect, it, vi } from 'vitest';

import { MemoryDeadLetterSink } from './dead-letter.js';
import { defineProcessor, runJob, type JobEnvelope, type ProcessorDeps } from './processor.js';

import type * as DbModule from '@fixflow/db';
import type { Database, Transaction } from '@fixflow/db';

/**
 * P8-T1 behaviour: a job that cannot be trusted never runs, a job that already
 * ran never runs twice, and a job that fails transiently fails loudly.
 *
 * These are the properties that decide whether a queue is safe for email, so they
 * are asserted against the real `runJob`, with only the database and the clock
 * stubbed. The database itself is covered by `jobs.integration.test.ts`.
 */

const TENANT_ID = '0193f2a4-6f5e-7c3d-9a10-2b3c4d5e6f70';

function makeDeps(overrides: Partial<ProcessorDeps> = {}): ProcessorDeps & {
  deadLetter: MemoryDeadLetterSink;
  logged: { message: string; detail?: Record<string, unknown> }[];
} {
  const deadLetter = new MemoryDeadLetterSink();
  const logged: { message: string; detail?: Record<string, unknown> }[] = [];

  const deps: ProcessorDeps = {
    // `withTenant` is stubbed out below via the module mock; the value here only
    // has to be truthy.
    db: {} as Database,
    deadLetter,
    reporter: { report: vi.fn(), close: () => Promise.resolve() },
    // Most jobs here act for a tenant that exists; the tests that care replace
    // this. Without it the default would reach for Postgres.
    tenantExists: vi.fn().mockResolvedValue(true),
    log: (message, detail) => {
      logged.push({ message, ...(detail === undefined ? {} : { detail }) });
    },
  };

  Object.assign(deps, overrides);

  return Object.assign(deps, { deadLetter, logged });
}

// `runJob` opens a tenant transaction, which needs a live database. Replacing
// `withTenant` with a pass-through keeps the claim/handle ordering intact while
// letting these tests run without Postgres.
vi.mock('@fixflow/db', async (importOriginal) => {
  const actual = await importOriginal<typeof DbModule>();
  return {
    ...actual,
    withTenant: async <T>(
      _db: unknown,
      _tenantId: string,
      work: (tx: Transaction) => Promise<T>,
    ): Promise<T> => work({} as Transaction),
    withoutTenant: async <T>(_db: unknown, work: (tx: Transaction) => Promise<T>): Promise<T> =>
      work({} as Transaction),
  };
});

function job(data: unknown, overrides: Partial<JobEnvelope> = {}): JobEnvelope {
  return { id: 'job-1', name: 'send', data, attemptsMade: 0, ...overrides };
}

describe('runJob', () => {
  it('dead-letters a tenant-scoped job with no tenant id and reports it', async () => {
    const handle = vi.fn();
    // `notifications` is tenant-scoped: its schema requires a tenant.
    const spec = defineProcessor({ queue: 'notifications', name: 'notify', handle });

    // No `tenantId` at all: row-level security would make this job a no-op at
    // best, and the job is not retryable into correctness.
    const deps = makeDeps();
    const outcome = await runJob(
      spec,
      job({ userId: TENANT_ID, title: 'Hello', body: 'World' }, { name: 'notify' }),
      deps,
    );

    expect(outcome).toBe('dead-letter');
    expect(handle).not.toHaveBeenCalled();

    expect(deps.deadLetter.entries).toHaveLength(1);
    const [entry] = deps.deadLetter.entries;
    expect(entry).toMatchObject({
      queue: 'notifications',
      jobId: 'job-1',
      tenantId: null,
      // The reason names the missing field, so triage does not need the payload.
      reason: expect.stringContaining('tenantId'),
    });

    // One event, with the searchable fields as tags rather than prose.
    expect(deps.reporter.report).toHaveBeenCalledTimes(1);
    const [error, context] = vi.mocked(deps.reporter.report).mock.calls[0] as [
      Error,
      Record<string, unknown>,
    ];
    expect(error.name).toBe('InvalidJobPayloadError');
    expect(context).toMatchObject({ queue: 'notifications', jobId: 'job-1', jobName: 'notify' });
  });

  it('runs an auth email without a tenant, which predates any organization', async () => {
    const handle = vi.fn();
    const spec = defineProcessor({ queue: 'email', name: 'send', handle });
    const deps = makeDeps({ claim: vi.fn().mockResolvedValue(true) });

    const outcome = await runJob(
      spec,
      job({
        tenantId: null,
        to: 'resident@example.com',
        template: 'verify-email',
        locale: 'ar',
        data: {},
      }),
      deps,
    );

    expect(outcome).toBe('done');
    expect(handle).toHaveBeenCalledTimes(1);
    expect(deps.deadLetter.entries).toHaveLength(0);
  });

  it('skips a retry whose claim is already taken', async () => {
    const handle = vi.fn();
    const spec = defineProcessor({ queue: 'email', name: 'send', handle });

    // The first attempt committed the claim and then the process died before
    // acknowledging; this is the redelivery.
    const claim = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const deps = makeDeps({ claim });

    const payload = {
      tenantId: TENANT_ID,
      to: 'resident@example.com',
      template: 'verify-email' as const,
      locale: 'ar' as const,
      data: {},
    };

    const first = await runJob(spec, job(payload), deps);
    const retry = await runJob(spec, job(payload), deps);

    expect(first).toBe('done');
    expect(retry).toBe('duplicate');
    expect(handle).toHaveBeenCalledTimes(1);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(deps.logged.map((line) => line.message)).toContain(
      'job already processed; skipping retry',
    );
  });

  it('rethrows a transient failure so the retry policy applies', async () => {
    const handle = vi.fn().mockRejectedValue(new Error('SMTP timeout'));
    const spec = defineProcessor({ queue: 'email', name: 'send', handle });
    const deps = makeDeps({ claim: vi.fn().mockResolvedValue(true) });

    await expect(
      runJob(
        spec,
        job({
          tenantId: TENANT_ID,
          to: 'resident@example.com',
          template: 'verify-email',
          locale: 'ar',
          data: {},
        }),
        deps,
      ),
    ).rejects.toThrow('SMTP timeout');

    // Reported, but not dead-lettered: BullMQ still has attempts left.
    expect(deps.reporter.report).toHaveBeenCalledTimes(1);
    expect(deps.deadLetter.entries).toHaveLength(0);
  });

  it('dead-letters a job with no id, which could never be made idempotent', async () => {
    const handle = vi.fn();
    const spec = defineProcessor({ queue: 'email', name: 'send', handle });
    const deps = makeDeps();

    const outcome = await runJob(spec, job({ tenantId: TENANT_ID }, { id: undefined }), deps);

    expect(outcome).toBe('dead-letter');
    expect(handle).not.toHaveBeenCalled();
    expect(deps.deadLetter.entries[0]?.reason).toContain('no id');
  });

  /**
   * P13-T10. A tenant that has been purged leaves queued jobs behind, and the
   * claim's foreign key turns each of them into a retry storm that ends in the
   * dead-letter queue. The runner now answers that question first.
   */
  describe('a job whose tenant was purged', () => {
    const cleanup = (overrides: Partial<ProcessorDeps> = {}) =>
      makeDeps({
        claim: vi.fn().mockResolvedValue(true),
        tenantExists: vi.fn().mockResolvedValue(false),
        ...overrides,
      });

    const cleanupJob = (id = 'job-purged') =>
      job({ tenantId: TENANT_ID, retentionDays: 30 }, { id, name: 'prune' });

    it('returns a final, successful skip instead of failing', async () => {
      const handle = vi.fn();
      const spec = defineProcessor({ queue: 'cleanup', name: 'prune', handle });
      const deps = cleanup();

      const outcome = await runJob(spec, cleanupJob(), deps);

      expect(outcome).toBe('orphaned');
      // The work is never attempted: there is no tenant to do it for.
      expect(handle).not.toHaveBeenCalled();
      // No claim is attempted either, which is the bug this replaces an
      // exception for: the claim would violate processed_jobs' foreign key.
      expect(deps.claim).not.toHaveBeenCalled();
    });

    it('neither reports an error nor dead-letters it', async () => {
      const spec = defineProcessor({ queue: 'cleanup', name: 'prune', handle: vi.fn() });
      const deps = cleanup();

      await runJob(spec, cleanupJob(), deps);

      expect(deps.reporter.report).not.toHaveBeenCalled();
      expect(deps.deadLetter.entries).toHaveLength(0);
      expect(deps.logged.map((line) => line.message)).toContain(
        'job skipped: its tenant no longer exists',
      );
    });

    it('stays skipped when the same job is delivered again, and under concurrency', async () => {
      const handle = vi.fn();
      const spec = defineProcessor({ queue: 'cleanup', name: 'prune', handle });
      const deps = cleanup();

      const first = await runJob(spec, cleanupJob(), deps);
      const redelivered = await runJob(spec, cleanupJob(), deps);

      // Two workers can dequeue the same stalled job at the same moment.
      const [left, right] = await Promise.all([
        runJob(spec, cleanupJob('job-contended'), deps),
        runJob(spec, cleanupJob('job-contended'), deps),
      ]);

      expect([first, redelivered, left, right]).toEqual([
        'orphaned',
        'orphaned',
        'orphaned',
        'orphaned',
      ]);
      expect(handle).not.toHaveBeenCalled();
      expect(deps.claim).not.toHaveBeenCalled();
      expect(deps.deadLetter.entries).toHaveLength(0);
    });

    it('leaves the global auth-email queue alone, which has no tenant at all', async () => {
      const handle = vi.fn();
      const spec = defineProcessor({ queue: 'email', name: 'send', handle });
      const tenantExists = vi.fn().mockResolvedValue(false);
      const deps = makeDeps({ claim: vi.fn().mockResolvedValue(true), tenantExists });

      const outcome = await runJob(
        spec,
        job({
          tenantId: null,
          to: 'resident@example.com',
          template: 'verify-email',
          locale: 'ar',
          data: {},
        }),
        deps,
      );

      // A tenantless job is not a job for a purged tenant: nothing to ask about.
      expect(outcome).toBe('done');
      expect(handle).toHaveBeenCalledTimes(1);
      expect(tenantExists).not.toHaveBeenCalled();
    });

    it('rethrows a failure of the check itself, which is not a purged tenant', async () => {
      const handle = vi.fn();
      const spec = defineProcessor({ queue: 'cleanup', name: 'prune', handle });
      const deps = makeDeps({
        claim: vi.fn().mockResolvedValue(true),
        tenantExists: vi.fn().mockRejectedValue(new Error('connection terminated')),
      });

      await expect(runJob(spec, cleanupJob(), deps)).rejects.toThrow('connection terminated');

      // A database that cannot answer is reported and retried, never mistaken for
      // a deleted tenant.
      expect(handle).not.toHaveBeenCalled();
      expect(deps.reporter.report).toHaveBeenCalledTimes(1);
      expect(deps.deadLetter.entries).toHaveLength(0);
    });
  });
});
