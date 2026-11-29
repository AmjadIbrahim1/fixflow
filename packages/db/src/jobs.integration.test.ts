import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createOrganization } from '../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../test/helpers/database.js';

import { createDatabase } from './client.js';
import { claimProcessedJob, pruneProcessedJobs } from './jobs.js';
import { processedJobs } from './schema/jobs.js';
import { withTenant, withoutTenant } from './tenant.js';

/**
 * The job claim, against a real database (P8-T1).
 *
 * The claim is the whole of the idempotency story, and every interesting
 * property of it is a database property: uniqueness is enforced by an index,
 * atomicity by the surrounding transaction, isolation by row-level security.
 * A unit test with a fake insert would prove the fake.
 */
describe('processed job claims', () => {
  let tdb: TestDatabase;
  let appPool: Pool;
  let appDb: ReturnType<typeof createDatabase>;
  let ownerDb: ReturnType<typeof createDatabase>;

  beforeAll(async () => {
    tdb = await startTestDatabase();
    appPool = new Pool({ connectionString: tdb.appConnectionString, max: 4 });
    appDb = createDatabase(appPool);
    ownerDb = tdb.db;
  }, 180_000);

  afterAll(async () => {
    await appPool.end();
    await tdb.close();
  });

  it('grants the claim to the first attempt only', async () => {
    const org = await createOrganization(ownerDb);

    const first = await withTenant(appDb, org.id, (tx) =>
      claimProcessedJob(tx, { tenantId: org.id, queue: 'email', jobId: 'job-1' }),
    );
    const second = await withTenant(appDb, org.id, (tx) =>
      claimProcessedJob(tx, { tenantId: org.id, queue: 'email', jobId: 'job-1' }),
    );

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('lets two tenants claim the same job id', async () => {
    // BullMQ job ids are unique per queue, but a producer that derived one from
    // caller-supplied input must not be able to suppress another tenant's work.
    const alpha = await createOrganization(ownerDb);
    const beta = await createOrganization(ownerDb);

    const claimedByAlpha = await withTenant(appDb, alpha.id, (tx) =>
      claimProcessedJob(tx, { tenantId: alpha.id, queue: 'email', jobId: 'shared-id' }),
    );
    const claimedByBeta = await withTenant(appDb, beta.id, (tx) =>
      claimProcessedJob(tx, { tenantId: beta.id, queue: 'email', jobId: 'shared-id' }),
    );

    expect(claimedByAlpha).toBe(true);
    expect(claimedByBeta).toBe(true);
  });

  it('forgets a claim whose transaction rolled back', async () => {
    // This is the property that makes the retry safe in both directions: if the
    // work fails, the claim fails with it, so the retry is allowed to run.
    const org = await createOrganization(ownerDb);

    await expect(
      withTenant(appDb, org.id, async (tx) => {
        await claimProcessedJob(tx, { tenantId: org.id, queue: 'sla', jobId: 'job-rollback' });
        throw new Error('work failed after claiming');
      }),
    ).rejects.toThrow('work failed after claiming');

    const retry = await withTenant(appDb, org.id, (tx) =>
      claimProcessedJob(tx, { tenantId: org.id, queue: 'sla', jobId: 'job-rollback' }),
    );

    expect(retry).toBe(true);
  });

  it('hides one tenant claims from another', async () => {
    const alpha = await createOrganization(ownerDb);
    const beta = await createOrganization(ownerDb);

    await withTenant(appDb, alpha.id, (tx) =>
      claimProcessedJob(tx, { tenantId: alpha.id, queue: 'exports', jobId: 'secret-job' }),
    );

    const visibleToBeta = await withTenant(appDb, beta.id, (tx) =>
      tx.select({ id: processedJobs.id }).from(processedJobs),
    );
    const visibleToAlpha = await withTenant(appDb, alpha.id, (tx) =>
      tx.select({ id: processedJobs.id }).from(processedJobs),
    );

    expect(visibleToBeta).toHaveLength(0);
    expect(visibleToAlpha).toHaveLength(1);
  });

  it('prunes only claims older than the cutoff', async () => {
    const org = await createOrganization(ownerDb);

    await withTenant(appDb, org.id, async (tx) => {
      await claimProcessedJob(tx, { tenantId: org.id, queue: 'cleanup', jobId: 'old' });
      await tx
        .update(processedJobs)
        .set({ processedAt: new Date('2020-01-01T00:00:00Z') })
        .where(sql`queue_name = 'cleanup'`);
    });
    await withTenant(appDb, org.id, (tx) =>
      claimProcessedJob(tx, { tenantId: org.id, queue: 'cleanup', jobId: 'fresh' }),
    );

    const removed = await withTenant(appDb, org.id, (tx) =>
      pruneProcessedJobs(tx, new Date('2021-01-01T00:00:00Z')),
    );

    const remaining = await withTenant(appDb, org.id, (tx) =>
      tx.select({ jobId: processedJobs.jobId }).from(processedJobs),
    );

    expect(removed).toBe(1);
    expect(remaining.map((row) => row.jobId)).toEqual(['fresh']);
  });

  it('rejects a blank queue name', async () => {
    const org = await createOrganization(ownerDb);

    await expect(
      withTenant(appDb, org.id, (tx) =>
        claimProcessedJob(tx, { tenantId: org.id, queue: '   ', jobId: 'job-blank' }),
      ),
    ).rejects.toThrow();
  });

  it('claims a tenantless job once, globally', async () => {
    // Auth email predates any organization. Its claim cannot live under a tenant,
    // so the partial unique index on (queue, job) where tenant_id is null is what
    // makes a retry skip.
    const first = await withoutTenant(appDb, (tx) =>
      claimProcessedJob(tx, { tenantId: null, queue: 'email', jobId: 'global-job' }),
    );
    const second = await withoutTenant(appDb, (tx) =>
      claimProcessedJob(tx, { tenantId: null, queue: 'email', jobId: 'global-job' }),
    );

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it('keeps tenantless claims invisible inside a tenant context', async () => {
    const org = await createOrganization(ownerDb);

    await withoutTenant(appDb, (tx) =>
      claimProcessedJob(tx, { tenantId: null, queue: 'email', jobId: 'global-secret' }),
    );

    const visibleToTenant = await withTenant(appDb, org.id, (tx) =>
      tx.select({ id: processedJobs.id }).from(processedJobs),
    );
    const visibleGlobally = await withoutTenant(appDb, (tx) =>
      tx
        .select({ id: processedJobs.id })
        .from(processedJobs)
        .where(eq(processedJobs.jobId, 'global-secret')),
    );

    expect(visibleToTenant).toHaveLength(0);
    expect(visibleGlobally).toHaveLength(1);
  });
});
