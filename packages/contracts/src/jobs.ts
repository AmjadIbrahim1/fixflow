import { EMAIL_TEMPLATES } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Queue and payload contracts (P8-T1).
 *
 * These live in `contracts` rather than in the worker because two processes have
 * to agree on them: the API enqueues, the worker consumes. A payload type that
 * existed only on one side would be a comment, and the first deploy where the two
 * drifted would be discovered through a support ticket rather than a type error.
 *
 * Every queue that exists is named here with the shape of the job it carries. The
 * payload is validated on **both** sides of Redis: the producer parses before
 * `add`, so a malformed payload fails in the request that caused it; the consumer
 * parses again, because the copy in Redis is the one an older deploy may have
 * written. A consumer that trusts the producer is trusting every producer that has
 * ever run.
 */

export const QUEUE_NAMES = [
  'email',
  'notifications',
  'sla',
  'reminders',
  'cleanup',
  'exports',
  'attachments',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

/** Where jobs go when they cannot be retried into correctness. */
export const DEAD_LETTER_QUEUE = 'dead-letter';

/**
 * Retry and retention policy, per queue (P8-T1).
 *
 * It lives here rather than in the worker because the **producer** is what stamps
 * a job's options: BullMQ reads `attempts` from the job, not from the worker that
 * picks it up. Keeping the table in the consumer package meant it was exported,
 * documented, and never applied — every job ran with the default single attempt.
 *
 * The default is three attempts with exponential backoff, which covers the
 * transient class of failure — a connection reset, an SMTP timeout. Queues whose
 * failure is worth insisting on get more attempts; queues whose work is expensive
 * per attempt get fewer.
 *
 * `removeOnComplete` keeps a short window of finished jobs: enough to answer "did
 * the email go out", not enough to grow Redis without bound. Failed jobs are kept
 * longer, because a failure nobody looked at is still a bug.
 */
export interface QueueJobOptions {
  attempts: number;
  backoff: { type: 'exponential'; delay: number };
  removeOnComplete: { age: number; count: number };
  removeOnFail: { age: number; count: number };
}

const DEFAULT_JOB_OPTIONS: QueueJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 86_400, count: 5_000 },
};

export const jobOptions: Record<QueueName, QueueJobOptions> = {
  // Mail is the one thing users notice immediately: worth more attempts.
  email: { ...DEFAULT_JOB_OPTIONS, attempts: 5, backoff: { type: 'exponential', delay: 10_000 } },
  notifications: { ...DEFAULT_JOB_OPTIONS },
  sla: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  reminders: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  cleanup: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  exports: { ...DEFAULT_JOB_OPTIONS, attempts: 2 },
  attachments: { ...DEFAULT_JOB_OPTIONS, attempts: 4 },
};

/**
 * Tenant-scoped payloads carry the tenant they act for.
 *
 * This is not decoration: the consumer opens its transaction with
 * `withTenant(tenantId)`, so a payload without a tenant cannot read or write a
 * tenant table at all — row-level security would make every read return nothing
 * and every write fail. A tenant-scoped job that arrives without one is
 * therefore guaranteed to be unauthorised or corrupt, and is dead-lettered on
 * sight rather than retried.
 *
 * Email is the one deliberate exception: auth mail exists before a person
 * belongs to any organization. Its schema says so explicitly (`nullable`), and
 * the worker runs it without tenant context. Everything else uses this required
 * field.
 */
const tenantId = z.string().uuid('tenantId must be a UUID');

/** Mirrors `EmailTemplate` in `@fixflow/shared`; the catalogue is the source. */
export const emailTemplate = z.enum(EMAIL_TEMPLATES);

export const jobLocale = z.enum(['ar', 'en']);

export const jobPayloads = {
  /**
   * One outbound email. Authentication must never wait on SMTP.
   *
   * Unlike every other payload, `tenantId` is nullable here. A verification or
   * password-reset message is sent before the person belongs to an organization
   * — registration happens first, joining later — so there is no tenant to put in
   * the payload. The worker runs those jobs with no tenant context, and the job
   * ledger has a global claim slot for exactly this case (migration 0021).
   */
  email: z.object({
    tenantId: tenantId.nullable(),
    to: z.string().email(),
    template: emailTemplate,
    locale: jobLocale,
    // Plain strings: nothing is rendered in the API process.
    data: z.record(z.string(), z.string()).default({}),
  }),

  /** An in-app notification for one user. */
  /**
   * One batched notification email (P8-T3).
   *
   * Deliberately scoped to a request rather than to a single message: the email
   * side is debounced (edge Q76), so the job that runs after the window asks "what
   * is still unsent for this request?" and answers it from the database. The in-app
   * rows were already written by the transaction that caused them; this payload
   * carries nothing about them, which is why it cannot drift from them.
   *
   * The shape replaced an earlier per-message payload (`userId`/`title`/`body`)
   * that no consumer ever read. A payload describing a message that is not the one
   * sent is worse than no payload.
   */
  notifications: z.object({
    tenantId,
    requestId: z.string().uuid(),
  }),

  /** One payment clock pass, scoped to the tenant whose clock is due. */
  sla: z.object({
    tenantId,
    reason: z.enum(['scheduled', 'on-create', 'on-update']).default('scheduled'),
  }),

  /**
   * A nudge that something is still open (P8-T6).
   *
   * Two shapes share one queue because they share one consumer: a work order that
   * nobody acknowledged or that stopped moving, and a resolved request waiting on
   * its requester. Exactly one id is required — a job naming neither is a producer
   * bug and is dead-lettered rather than guessed at.
   */
  reminders: z
    .object({
      tenantId,
      workOrderId: z.string().uuid().optional(),
      requestId: z.string().uuid().optional(),
    })
    .refine((payload) => payload.workOrderId !== undefined || payload.requestId !== undefined, {
      message: 'a reminder job needs a workOrderId or a requestId',
    }),

  /** Deletes rows that have outlived their retention window. */
  cleanup: z.object({
    tenantId,
    retentionDays: z.number().int().positive().max(3_650).default(30),
  }),

  /**
   * A tenant asked for a CSV of one of its tables (P9-T3).
   *
   * `resource` is narrowed to what an exporter exists for. `assets` and `users` used
   * to be listed here and had no producer and no column layout, which is a job that
   * could only ever dead-letter.
   *
   * `scope` is the **decision** the API already made, carried to the process that
   * writes the file. Without it the worker would have to either re-derive
   * visibility (a second implementation of "which rows may I see", the exact leak
   * the export module avoids) or export the whole tenant to a resident. The
   * membership id and the flag travel together because they are one answer.
   */
  exports: z.object({
    tenantId,
    requestedBy: z.string().uuid(),
    resource: z.enum(['requests', 'work-orders']),
    /**
     * The caller's resolved visibility, and the filters they asked for.
     *
     * `scopeToMember` is `null` for a caller who sees the whole tenant and the
     * membership id otherwise — the same field `buildExportFilters` produces, so
     * the job cannot describe a scope the export query does not understand.
     */
    scopeToMember: z.string().uuid().nullable(),
    filters: z
      .object({
        status: z.string().max(40).optional(),
        priority: z.string().max(40).optional(),
        categoryId: z.string().uuid().optional(),
        unitId: z.string().uuid().optional(),
        propertyId: z.string().uuid().optional(),
        requesterId: z.string().uuid().optional(),
        q: z.string().max(200).optional(),
        from: z.string().max(40).optional(),
        to: z.string().max(40).optional(),
      })
      .default({}),
  }),

  /** Post-upload work: thumbnails, virus scan, metadata. */
  attachments: z.object({
    tenantId,
    attachmentId: z.string().uuid(),
  }),
} as const satisfies Record<QueueName, z.ZodTypeAny>;

export type JobPayload<Q extends QueueName> = z.infer<(typeof jobPayloads)[Q]>;

export function isQueueName(value: string): value is QueueName {
  return (QUEUE_NAMES as readonly string[]).includes(value);
}

/**
 * Validates a payload on the producer side.
 *
 * Returns the parsed value so callers enqueue exactly what the consumer will
 * parse, rather than what the caller happened to pass — including defaults the
 * caller left out.
 */
export function parseJobPayload<Q extends QueueName>(queue: Q, payload: unknown): JobPayload<Q> {
  return jobPayloads[queue].parse(payload) as JobPayload<Q>;
}
