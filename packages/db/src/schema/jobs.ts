import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.js';

/**
 * One row per queue job that has been carried out (P8-T1).
 *
 * This table exists so that "did this job already run?" is a fact the database
 * can answer, instead of something BullMQ hopes is true. BullMQ's own
 * `attempts` counter lives in Redis: it survives a worker restart but not a
 * Redis flush, and it says nothing about whether the *side effects* of the job
 * were committed. A retried job whose first attempt committed its work and then
 * died before acknowledging would be run twice, and the second run is how a
 * resident gets two emails.
 *
 * The uniqueness is what makes the claim atomic. The processor inserts a row for
 * (tenant, queue, job) **inside the same transaction** as the work itself:
 *
 *  - the insert succeeds → this is the only attempt that will run the work;
 *  - the insert conflicts → the work was already committed by an earlier
 *    attempt, so the retry is skipped;
 *  - the transaction aborts → neither the claim nor the work survives, and the
 *    retry runs both. That last case is the reason the claim cannot live in a
 *    separate transaction: a claim that commits before the work would let a
 *    crash after the claim but before the work lose the job permanently.
 *
 * `tenant_id` is part of the key rather than just an isolation column. BullMQ
 * job ids are unique per queue, so in practice (queue, job) would be enough —
 * but a producer that derived an id from caller-supplied input could then let
 * one tenant's claim suppress another tenant's job. Making the tenant part of
 * the identity means a collision can only ever be a collision with itself.
 *
 * Auth email is the exception: it exists before its recipient belongs to a
 * tenant. Those rows carry a null tenant and are made unique by a partial index
 * on `(queue_name, job_id)`; the global RLS policy only admits them when there
 * is no tenant context at all (migration 0021).
 *
 * Rows are pruned by the cleanup job; `processed_jobs_tenant_processed_idx`
 * exists for that sweep.
 */
export const processedJobs = pgTable(
  'processed_jobs',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    /**
     * The tenant the job acts for, or `null` for the one global case: auth email
     * exists before its recipient belongs to an organization. Tenant-scoped jobs
     * still must supply it; the processor validates that before opening a
     * transaction.
     */
    tenantId: uuid('tenant_id').references(() => organizations.id, { onDelete: 'cascade' }),
    /** The BullMQ queue the job arrived on. */
    queueName: text('queue_name').notNull(),
    /** The BullMQ job id — the idempotency key. */
    jobId: text('job_id').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'processed_jobs_queue_not_blank',
      sql`length(btrim(${table.queueName})) between 1 and 64`,
    ),
    check('processed_jobs_job_id_not_blank', sql`length(btrim(${table.jobId})) between 1 and 200`),
    unique('processed_jobs_tenant_queue_job_unique').on(
      table.tenantId,
      table.queueName,
      table.jobId,
    ),
    /**
     * Global claims need their own uniqueness: SQL treats nulls as distinct, so
     * the triple above would happily accept two `(null, email, job)` rows. The
     * partial index is the only thing that makes a tenantless retry skip.
     */
    uniqueIndex('processed_jobs_global_queue_job_unique')
      .on(table.queueName, table.jobId)
      .where(sql`${table.tenantId} is null`),
    index('processed_jobs_tenant_processed_idx').on(table.tenantId, table.processedAt),
  ],
);

export type ProcessedJob = typeof processedJobs.$inferSelect;
export type NewProcessedJob = typeof processedJobs.$inferInsert;
