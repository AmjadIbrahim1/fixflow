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
});
