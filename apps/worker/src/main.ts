import { loadEnvFile } from 'node:process';

import {
  findReminderTargets,
  listActiveTenantIds,
  listExpiredOrganizationIds,
  listExpiredSandboxOrganizationIds,
  memberRecipient,
  openDatabase,
  pruneProcessedJobs,
  purgeOrganizations,
  readRequestExportBatch,
  readWorkOrderExportBatch,
  resolvedExportFilters,
  runSlaScan,
  runPreventiveScan,
  tenantStorageKeys,
  withTenant,
  withoutTenant,
} from '@fixflow/db';
import {
  NOTIFICATION_DIGEST_WINDOW_MS,
  exportHeader,
  exportLine,
  notificationDigestJobId,
  reminderDayKey,
} from '@fixflow/shared';
// The storage drivers touch `node:fs`, so they are a subpath rather than part of
// the barrel the browser imports.
import { createStorageDriver, resolveStorageRoot } from '@fixflow/shared/storage';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';

import { BullMqDeadLetterSink } from './dead-letter.js';
import { assertDiscoveryRole } from './discovery-role.js';
import { createLogger } from './logger.js';
import { createMailDriver } from './mail/index.js';
import { createSuppressedMailDriver } from './mail/suppressed.js';
import { startPeriodicLoop } from './periodic-loop.js';
import { runPreventiveSweep } from './preventive-sweep.js';
import { createCleanupProcessor } from './processors/cleanup.js';
import { createEmailProcessor } from './processors/email.js';
import { createExportProcessor, createExportStorage } from './processors/exports.js';
import { createNotificationDigestProcessor } from './processors/notifications.js';
import { createReminderProcessor } from './processors/reminders.js';
import { DEAD_LETTER_QUEUE, QUEUE_NAMES, jobOptions, parseJobPayload } from './queues.js';
import { createRealtimePublisher } from './realtime.js';
import { runReminderSweep } from './reminder-sweep.js';
import { createErrorReporter } from './reporter.js';
import { createWorkerRuntime } from './runtime.js';
import { startScanLoop } from './scan-loop.js';
import { runTenantPurge } from './tenant-purge.js';

import type { DrainResult } from './shutdown.js';
import type { MailDriver } from '@fixflow/shared';

/**
 * Worker process entrypoint (P8-T1).
 *
 * The worker exists because the API must never do slow work inline: a password
 * reset response is not worth waiting on SMTP for, and an export that takes ninety
 * seconds must not hold a request handler. It is a separate *process* rather than a
 * pool inside the API so that a scan that fails, or a queue that saturates, cannot
 * take the HTTP server with it.
 *
 * The shape below is the one every long-lived process in this repo uses — validate
 * config, build infrastructure, start work, shut down cleanly on a signal — and it
 * is deliberately boring.
 */

/** How often the SLA scan looks for due clocks. */
const SCAN_INTERVAL_MS = 60_000;

/** How often the worker looks for reminders and due retention sweeps. */
const SWEEP_INTERVAL_MS = 5 * 60_000;

/** An unset variable in a `.env` file is an empty string, not an absent one. */
const optionalString = z
  .string()
  .optional()
  .transform((value) => (value === '' ? undefined : value));

/**
 * Configuration, validated before anything connects.
 *
 * The database URLs are required; everything with a sensible default has one, and
 * the Sentry DSN is optional on purpose — a worker that refuses to start because
 * telemetry is misconfigured is a worse outage than the one telemetry exists to
 * find.
 */
const SESSION_SECRET_PLACEHOLDERS = new Set([
  'replace-me-with-a-long-random-value',
  'replace-with-a-long-random-value',
  'replace-me',
  'changeme',
  'change-me',
  'secret',
  'development-secret',
  'test-session-secret-at-least-32-characters',
]);

const envSchema = z
  .object({
    /** Runtime role: RLS applies to every tenant-scoped statement. */
    DATABASE_URL_APP: z.string().min(1, 'DATABASE_URL_APP is required'),
    /**
     * Owner role. The purge still uses it: the delete runs inside `withTenant`, so
     * the FORCE policy is satisfied without BYPASSRLS, and this connection keeps the
     * write privilege discovery must not have.
     */
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    /**
     * Cross-tenant discovery role (P13-T4 / §24.6).
     *
     * Optional on a laptop, where `DATABASE_URL` is the local superuser owner.
     * Production points this at `fixflow_discovery` — LOGIN + BYPASSRLS with SELECT
     * on the five discovery tables only. Without it the scans return nothing on a
     * managed database whose owner is not a superuser.
     */
    DATABASE_URL_DISCOVERY: optionalString,
    /** Required from P8: the queues live here. */
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    /** Jobs one queue's worker runs concurrently. */
    WORKER_CONCURRENCY: z.coerce.number().int().positive().max(50).default(5),
    /** Absent disables error reporting. */
    SENTRY_DSN: optionalString.pipe(z.string().url().optional()),
    /**
     * The Sentry environment (P13-T5). Defaults to `NODE_ENV`, and exists
     * separately because a demo deployment runs `NODE_ENV=production` while its
     * events should still be distinguishable from the real deployment's.
     */
    SENTRY_ENVIRONMENT: optionalString,
    /** Stamped on Sentry events so a regression is attributable to a release. */
    RELEASE_VERSION: optionalString,

    /**
     * Email transport: `smtp` (Mailpit or your own server), `resend`, or `none`.
     *
     * `none` is the explicit "send nothing" switch (2026-12-06). It used to be
     * implied by `DEMO_MODE`, which made two unrelated decisions into one: a demo
     * that wanted a real provider could not have it, and a deployment that wanted
     * silence had to claim to be a demo. A public demo sets `none` unless its
     * operator has verified a sending domain.
     *
     * `MAIL_DRIVER=resend` outside production is supported **and redirected** when
     * `DEV_TEST_EMAIL` is set: every message goes there with a `[DEV] ` subject
     * prefix, so a real provider key can be exercised without mailing a real person.
     */
    MAIL_DRIVER: z.enum(['smtp', 'resend', 'none']).default('smtp'),
    MAIL_FROM: z.string().default('FixFlow Dev <onboarding@resend.dev>'),
    SMTP_HOST: z.string().default('127.0.0.1'),
    SMTP_PORT: z.coerce.number().int().positive().default(1025),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    RESEND_API_KEY: optionalString,
    /**
     * The single inbox every development message is delivered to (see
     * `mail/redirect.ts`). Absent means "no redirect" — the driver then sends to
     * the real recipient, which is only ever correct outside a shared environment.
     */
    DEV_TEST_EMAIL: optionalString,

    /**
     * The public web origin, for the links inside an outgoing email.
     *
     * The worker composes notification digests, and a digest without a working link
     * is a dead end. Same variable name the API uses, so one `.env` configures both.
     */
    WEB_PUBLIC_URL: z.string().url().default('http://127.0.0.1:5173'),

    /**
     * Object storage for stored exports (P9-T3).
     *
     * The worker writes the file and mints the link, so it needs the same three
     * values the API uses. `SESSION_SECRET` signs both the session cookie and the
     * storage link — one secret, because a second one would be a second thing to
     * rotate and the first deployment that forgot to rotate both would be a
     * signature that verifies in one process and not the other.
     */
    STORAGE_LOCAL_DIR: z.string().default('./uploads'),
    STORAGE_DRIVER: z.enum(['local', 'r2']).default('local'),
    R2_ACCOUNT_ID: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_BUCKET: optionalString,
    API_PUBLIC_URL: z.string().url().default('http://127.0.0.1:4000'),
    SESSION_SECRET: z
      .string()
      .min(32, 'SESSION_SECRET must be at least 32 characters')
      .refine(
        (value) => !SESSION_SECRET_PLACEHOLDERS.has(value.trim().toLowerCase()),
        'SESSION_SECRET is a published placeholder; generate one with `openssl rand -base64 32`',
      ),

    /** Sandbox mode accepts jobs and is a demo (edgeCases Q100, P13-T12). */
    DEMO_MODE: z
      .string()
      .optional()
      .transform((value) =>
        ['true', '1', 'yes', 'on'].includes((value ?? '').trim().toLowerCase()),
      ),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER !== 'r2') return;

    for (const key of [
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_BUCKET',
    ] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: 'is required when STORAGE_DRIVER=r2',
        });
      }
    }
  });

function loadEnv(): z.infer<typeof envSchema> {
  /**
   * The same `.env` the API reads, loaded before the schema is parsed.
   *
   * Without this, `pnpm -C apps/worker dev` starts with an empty environment and
   * exits on `DATABASE_URL_APP is required`, while the documented command in the
   * README looks correct. Production sets real variables and must not read a
   * stray file, so the loading is development-only — and `loadEnvFile` never
   * overrides a variable that is already set.
   */
  if (process.env['NODE_ENV'] !== 'production') {
    for (const file of ['.env.local', '.env', '../../.env.local', '../../.env']) {
      try {
        loadEnvFile(file);
      } catch {
        // Absent files are expected: the repository ships `.env.example`, not
        // `.env`, and a developer may keep only one of the four paths.
      }
    }
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      console.error(`[worker] invalid configuration: ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  return parsed.data;
}

async function main(): Promise<void> {
  const env = loadEnv();

  const { log } = createLogger({ level: env.LOG_LEVEL });

  const reporter = createErrorReporter({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    release: env.RELEASE_VERSION,
  });
  log('observability configured', {
    errorReporting: env.SENTRY_DSN === undefined ? 'logs-only' : 'sentry',
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    release: env.RELEASE_VERSION ?? null,
  });

  const appDatabase = openDatabase({
    connectionString: env.DATABASE_URL_APP,
    onIdleError: (error) => {
      log('database idle connection error', { error: String(error) });
    },
  });

  const ownerDatabase = openDatabase({ connectionString: env.DATABASE_URL });

  /**
   * Discovery is a separate connection because it is a separate privilege.
   *
   * The worker reads every tenant on a schedule; with FORCE RLS and a non-superuser
   * owner (Neon, RDS, Cloud SQL) that read correctly returns nothing. The env falls
   * back to `DATABASE_URL` so a laptop keeps working, but production sets the
   * SELECT-only `fixflow_discovery` role.
   */
  const discoveryDatabase = openDatabase({
    connectionString: env.DATABASE_URL_DISCOVERY ?? env.DATABASE_URL,
  });

  // Refuse to start on a connection that cannot see every tenant (P13-T18, F8).
  // Without this the sweeps do not fail — they find nothing and report success.
  const discoveryRole = await assertDiscoveryRole(discoveryDatabase.db);
  log('discovery role verified', {
    role: discoveryRole.role,
    superuser: discoveryRole.superuser,
    bypassesRls: discoveryRole.bypassesRls,
  });

  /**
   * BullMQ takes ownership of the connection's blocking reads, so
   * `maxRetriesPerRequest` must be null: a command that is retried forever is
   * correct here and wrong everywhere else.
   */
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  // ioredis emits `error` on the EventEmitter; without a listener the first blip
  // takes the worker down with an unhandled event, mid-drain and mid-scan.
  connection.on('error', (error: unknown) => {
    log('queue redis connection error', {
      error: error instanceof Error ? error.message : String(error),
    });
  });

  /**
   * The write-only side of the API's realtime channel.
   *
   * Built on the queue connection: the emitter only publishes, so it needs no
   * subscriber client and no second connection to explain to the shutdown path.
   */
  const realtime = createRealtimePublisher({ redis: connection, log });

  const deadLetterQueue = new Queue(DEAD_LETTER_QUEUE, { connection });
  const deadLetter = new BullMqDeadLetterSink(deadLetterQueue);

  /**
   * The transport is chosen once, at startup.
   *
   * `MAIL_DRIVER=none` is the no-op driver: the job still completes (so a queue
   * does not fill with retries) but nothing leaves the process. It is a mail
   * decision, not a demo decision — a demo whose operator has verified a sending
   * domain sets `resend` and gets real delivery (2026-12-06).
   */
  const mailer: MailDriver =
    env.MAIL_DRIVER === 'none'
      ? createSuppressedMailDriver(log)
      : createMailDriver({
          driver: env.MAIL_DRIVER,
          from: env.MAIL_FROM,
          // Outside production, every message is redirected to one inbox. The
          // factory treats a missing value as production, so both are passed.
          environment: env.NODE_ENV,
          ...(env.DEV_TEST_EMAIL === undefined || env.DEV_TEST_EMAIL === ''
            ? {}
            : { devTestEmail: env.DEV_TEST_EMAIL }),
          smtp: {
            host: env.SMTP_HOST,
            port: env.SMTP_PORT,
            ...(env.SMTP_USER === undefined || env.SMTP_USER === '' ? {} : { user: env.SMTP_USER }),
            ...(env.SMTP_PASSWORD === undefined || env.SMTP_PASSWORD === ''
              ? {}
              : { password: env.SMTP_PASSWORD }),
          },
          ...(env.RESEND_API_KEY === undefined || env.RESEND_API_KEY === ''
            ? {}
            : { resendApiKey: env.RESEND_API_KEY }),
        });

  /**
   * Says out loud where development mail goes.
   *
   * A redirect that only exists in code is the kind of thing an operator
   * discovers by not receiving mail. One startup line answers "which transport,
   * and will my users be mailed?" before the first job runs.
   */
  if (env.NODE_ENV !== 'production' && (env.DEV_TEST_EMAIL ?? '') !== '') {
    log('development email redirect active', {
      driver: env.MAIL_DRIVER,
      to: env.DEV_TEST_EMAIL,
      note: 'every message is delivered here with a [DEV] subject prefix',
    });
  }

  /**
   * One storage driver for the process (P9-T3, P10-T3, P13-T4).
   *
   * Stored exports need it to write the file, the tenant purge needs it to delete
   * a departing organization's attachments, and the cleanup sweep needs it to
   * reclaim an invoice PDF left by a crash before the issue commit. The factory
   * reads the same env as the API, so `STORAGE_DRIVER=r2` cannot put the worker on
   * S3 while the API signs local links: one backend, one signing secret.
   */
  const storage = createStorageDriver(
    env.STORAGE_DRIVER === 'r2'
      ? {
          driver: 'r2',
          accountId: env.R2_ACCOUNT_ID!,
          accessKeyId: env.R2_ACCESS_KEY_ID!,
          secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
          bucket: env.R2_BUCKET!,
        }
      : {
          driver: 'local',
          // Anchored to the workspace root: `./uploads` must mean the same
          // directory to the API, which serves the link, and to the worker.
          root: resolveStorageRoot(env.STORAGE_LOCAL_DIR, import.meta.url),
          secret: env.SESSION_SECRET,
          baseUrl: env.API_PUBLIC_URL,
        },
  );

  /**
   * Handlers registered so far.
   *
   * The queue *contracts* for all seven queues exist in `queues.ts` and the API can
   * already enqueue them. Only the ones with a real handler consume here: a queue
   * with no worker is a backlog that waits for its consumer, which is recoverable;
   * a worker with a stub handler would dead-letter every job the moment a producer
   * was wired up, which is not.
   */
  const processors = [
    createCleanupProcessor({ log, storage }),
    createEmailProcessor({ mailer, log }),
  ];

  /**
   * The digest producer, inside the worker.
   *
   * A digest is one message per recipient per window, so the processor hands a
   * finished message to the `email` queue rather than sending it itself: delivery,
   * rendering and bounce handling already live there, and a second sender would be
   * a second place for them to diverge.
   */
  const emailQueue = new Queue('email', {
    connection,
    defaultJobOptions: jobOptions.email,
  });

  processors.push(
    createNotificationDigestProcessor({
      log,
      deliver: async (message) => {
        // `detail` is one short line, locale-neutral on purpose: the sentence
        // around it comes from the template in the recipient's language.
        const detail =
          message.requestCode === null
            ? `${message.count}`
            : `${message.requestCode} · ${message.count}`;

        await emailQueue.add(
          'send',
          {
            tenantId: message.tenantId,
            to: message.to,
            template: 'notification-digest' as const,
            locale: message.locale,
            data: {
              actionUrl: `${env.WEB_PUBLIC_URL}/app/requests/${message.requestId}`,
              detail,
            },
          },
          { jobId: message.jobId },
        );
      },
    }),
  );

  /**
   * Reminders (P8-T6).
   *
   * The handler is the only place a nudge is written, and it publishes the
   * realtime hint for each row it created — the same contract the API's
   * notification producers follow, so the bell updates without a refetch.
   */
  processors.push(
    createReminderProcessor({
      log,
      onNotification: (notification) => {
        realtime.publish({
          type: 'notification.created',
          tenantId: notification.tenantId,
          recipientMemberId: notification.recipientMemberId,
          notificationId: notification.id,
          notificationType: notification.type,
        });
      },
    }),
  );

  const remindersQueue = new Queue('reminders', {
    connection,
    defaultJobOptions: jobOptions.reminders,
  });
  const cleanupQueue = new Queue('cleanup', {
    connection,
    defaultJobOptions: jobOptions.cleanup,
  });
  /**
   * The worker's own digest producer (P8-T6).
   *
   * An SLA escalation writes its in-app rows inside the scan's tenant transaction;
   * the email half is a scheduled job, and the worker is the process that knows an
   * escalation just happened. Sharing the job-id helper with the API means the
   * request's notifications collapse into one message per window no matter which
   * process produced them.
   */
  const notificationsQueue = new Queue('notifications', {
    connection,
    defaultJobOptions: jobOptions.notifications,
  });

  /**
   * Stored exports (P9-T3).
   *
   * The reader is the **API's** query (`readRequestExportBatch`), so a queued
   * export and a streamed one cannot disagree about which rows exist. The job
   * carries `requestedBy`; the row read is scoped to the whole tenant because the
   * API resolved visibility before enqueuing, and a payload never carries a
   * permission decision.
   */
  const exportStorage = createExportStorage(storage);

  processors.push(
    createExportProcessor({
      log,
      store: {
        ...exportStorage,
        async read({ tenantId, resource, scopeToMember, filters }) {
          /**
           * The scope is the job's, and it is a **decision the API already made**,
           * not a permission this process re-reads. `scopeToMember` is `null` for a
           * caller who sees the whole tenant and their membership id otherwise, so a
           * resident's export cannot contain the queue no matter who calls it.
           */
          const scope = {
            tenantId,
            membershipId: scopeToMember ?? '',
            seesEverything: scopeToMember === null,
          };
          const resolved = resolvedExportFilters(scopeToMember, filters);
          const rows: Record<string, unknown>[] = [];

          if (resource === 'requests') {
            let cursor: { createdAt: Date; id: string } | null = null;
            for (;;) {
              const batch = await readRequestExportBatch(appDatabase.db, scope, resolved, cursor);
              for (const row of batch.rows) rows.push(row as unknown as Record<string, unknown>);
              if (!batch.hasMore) break;
              const last = batch.rows.at(-1);
              if (last === undefined) break;
              cursor = { createdAt: last.createdAt, id: last.id };
            }
          } else {
            let cursor: { createdAt: Date; id: string } | null = null;
            for (;;) {
              const batch = await readWorkOrderExportBatch(appDatabase.db, scope, resolved, cursor);
              for (const row of batch.rows) rows.push(row as unknown as Record<string, unknown>);
              if (!batch.hasMore) break;
              const last = batch.rows.at(-1);
              if (last === undefined) break;
              cursor = { createdAt: last.createdAt, id: last.id };
            }
          }

          return rows;
        },
      },
      deliverEmail: async (message) => {
        await emailQueue.add(
          'send',
          {
            tenantId: null,
            to: message.to,
            template: 'export-ready' as const,
            locale: message.locale,
            data: message.data,
          },
          // The signed URL identifies the file, so a retried job cannot mail the
          // same link twice.
          {
            jobId: `export-ready-${Math.abs(hashString(message.data['actionUrl'] ?? message.to))}`,
          },
        );
      },
      resolveRecipient: async (tenantId, memberId) =>
        withTenant(appDatabase.db, tenantId, async (tx) => {
          const recipient = await memberRecipient(tx, tenantId, memberId);
          return recipient === null ? null : { email: recipient.email, locale: recipient.locale };
        }),
      header: exportHeader,
      line: exportLine,
    }),
  );

  const deferred = QUEUE_NAMES.filter(
    (queue) => !processors.some((processor) => processor.queue === queue),
  );
  const runtime = createWorkerRuntime({
    connection,
    concurrency: env.WORKER_CONCURRENCY,
    db: appDatabase.db,
    deadLetter,
    reporter,
    log,
    processors,
  });
  runtime.start();

  if (deferred.length > 0) {
    log('queues declared but not yet consumed; jobs on them will wait', { queues: deferred });
  }

  const loop = startScanLoop({
    intervalMs: SCAN_INTERVAL_MS,
    runScan: () =>
      runSlaScan({
        db: appDatabase.db,
        // Discovery only; the tenant-scoped work itself runs through `appDatabase`.
        ownerDb: discoveryDatabase.db,
        /**
         * A created escalation is announced on the socket the moment it exists.
         *
         * The scan's own catch-up rule makes this safe to run after a long outage:
         * it writes one row per breach level and this hook fires once per row, so
         * a restart announces each breach exactly once rather than once per scan.
         */
        onEscalation: async (escalation) => {
          realtime.publish({
            type: 'sla.breached',
            tenantId: escalation.tenantId,
            requestId: escalation.requestId,
            level: escalation.level,
            reason: escalation.reason,
          });

          // The scan wrote one in-app row per person who can act. Each row is a
          // hint for that person's bell, and the request's pending rows collapse
          // into one email after the shared window.
          for (const notification of escalation.notifications) {
            realtime.publish({
              type: 'notification.created',
              tenantId: notification.tenantId,
              recipientMemberId: notification.recipientMemberId,
              notificationId: notification.id,
              notificationType: notification.type,
            });
          }

          if (escalation.notifications.length > 0) {
            // Best-effort, like every post-commit queue call: the rows are already
            // durable, and a Redis blip must not make the scan look failed. The
            // failure is logged because a batch that never got scheduled means the
            // email waits for the next event on this request.
            try {
              await notificationsQueue.add(
                'digest',
                parseJobPayload('notifications', {
                  tenantId: escalation.tenantId,
                  requestId: escalation.requestId,
                }),
                {
                  jobId: notificationDigestJobId({
                    tenantId: escalation.tenantId,
                    requestId: escalation.requestId,
                    at: new Date(),
                  }),
                  delay: NOTIFICATION_DIGEST_WINDOW_MS,
                },
              );
            } catch (error) {
              log('failed to queue the notification digest', {
                tenantId: escalation.tenantId,
                requestId: escalation.requestId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        },
      }),
    log,
    onError: (error) => {
      log('sla scan failed', { error: String(error) });
      // The scan is the only part of the worker that acts without a job, so a
      // failure here has no queue entry to point at. Reported with its own tag.
      reporter.report(error, { source: 'sla_scan' });
    },
  });

  // The first tick runs immediately: a worker that was down has a backlog, and
  // waiting a full interval to start clearing it is a minute of avoidable overdue.
  void loop.tick();

  /**
   * The five-minute sweep (P8-T6).
   *
   * Three things happen here, and each is idempotent on its own:
   *
   *  1. **Reminders** — discovery names targets, and one deterministic job per
   *     target per hour bucket is queued (the processor's claim is permanent, so
   *     a daily id would swallow the escalation; the notification key still
   *     allows one message per stage per day). The processor decides; this does not.
   *  2. **Retention** — one cleanup job per tenant per day, so a worker restarted
   *     five times does not run five purges.
   *  3. **Organization grace** — the one purge that has to see every tenant, run
   *     from the owner connection and reported by id when it removes anything.
   */
  const sweep = startPeriodicLoop({
    intervalMs: SWEEP_INTERVAL_MS,
    log,
    run: async () => {
      const now = new Date();

      await runReminderSweep({
        findTargets: (at) => findReminderTargets(discoveryDatabase.db, at),
        now: () => now,
        log,
        enqueue: async (target, jobId) => {
          const id = target.kind === 'work_order' ? target.workOrderId : target.requestId;
          if (id === null) return;

          const payload =
            target.kind === 'work_order'
              ? { tenantId: target.tenantId, workOrderId: id }
              : { tenantId: target.tenantId, requestId: id };

          await remindersQueue.add('reminders', parseJobPayload('reminders', payload), {
            jobId,
          });
        },
      });

      const tenantIds = await listActiveTenantIds(discoveryDatabase.db);

      /**
       * Preventive maintenance (P10-T5).
       *
       * After the reminders and before the cleanup fan-out: the scan generates
       * requests, and a request that exists for one more tick is a work order a
       * dispatcher sees one sweep later. It speaks only when it did something.
       */
      await runPreventiveSweep({
        scan: () =>
          runPreventiveScan({
            db: appDatabase.db,
            ownerDb: discoveryDatabase.db,
            now,
            onError: (tenantId, error) => {
              log('preventive scan failed for tenant', { tenantId, error: String(error) });
            },
          }),
        log,
      });

      /**
       * Global job-claim retention. Auth emails are tenantless, so their
       * processed_jobs rows carry NULL and are invisible to the per-tenant
       * cleanup jobs. This sweep runs with an empty tenant context so the global
       * RLS policy can delete them.
       */
      await withoutTenant(appDatabase.db, (tx) =>
        pruneProcessedJobs(tx, new Date(now.getTime() - 30 * 24 * 60 * 60_000)),
      );

      for (const tenantId of tenantIds) {
        await cleanupQueue.add(
          'prune',
          parseJobPayload('cleanup', { tenantId, retentionDays: 30 }),
          { jobId: `cleanup-${tenantId}-${reminderDayKey(now)}` },
        );
      }

      /**
       * Organization grace (P10-T3). The one purge that has to see every tenant,
       * run from the owner connection.
       *
       * Objects go first: the rows are the only index of where a tenant's stored
       * files live, so a tenant whose storage could not be emptied is postponed a
       * sweep rather than purged — see `tenant-purge.ts`.
       */
      await runTenantPurge({
        now: () => now,
        log,
        store: {
          listExpired: (at) => listExpiredOrganizationIds(discoveryDatabase.db, at),
          storageKeys: (tenantId) =>
            withTenant(appDatabase.db, tenantId, (tx) => tenantStorageKeys(tx, tenantId)),
          deleteObject: (key) => storage.delete(key),
          purge: (ids) => purgeOrganizations(ownerDatabase.db, ids),
        },
      });

      /**
       * Sandbox expiry (P13-T6 / edge Q99).
       *
       * A visitor's tenant lives for six hours and then has to disappear on its
       * own — nobody is going to ask. Same ordering as the grace purge above
       * (objects, then rows) because the rule is the same: the rows are the only
       * index of where the bytes live. `label` keeps the two log lines apart.
       */
      await runTenantPurge({
        now: () => now,
        log,
        label: 'sandbox',
        store: {
          listExpired: (at) => listExpiredSandboxOrganizationIds(discoveryDatabase.db, at),
          storageKeys: (tenantId) =>
            withTenant(appDatabase.db, tenantId, (tx) => tenantStorageKeys(tx, tenantId)),
          deleteObject: (key) => storage.delete(key),
          purge: (ids) => purgeOrganizations(ownerDatabase.db, ids),
        },
      });
    },
    onError: (error) => {
      log('sweep failed', { error: String(error) });
      // Reminders, retention and the organization purge share this loop; the
      // tag says the periodic work failed, and the log line says which phase.
      reporter.report(error, { source: 'sweep' });
    },
  });

  // Same reasoning as the SLA scan: a worker that was down owes a sweep now.
  void sweep.tick();

  log('worker started', {
    scanIntervalMs: SCAN_INTERVAL_MS,
    sweepIntervalMs: SWEEP_INTERVAL_MS,
    consuming: runtime.consuming(),
    concurrency: env.WORKER_CONCURRENCY,
  });

  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      log('second signal received, exiting immediately', { signal });
      process.exit(1);
    }
    shuttingDown = true;
    log('shutdown started', { signal });

    // Stop the scan first: it is the only thing that can start new work on its own.
    loop.stop();
    sweep.stop();

    // A hard ceiling for the whole shutdown, not just the queue drain: a forced
    // `close` that itself hangs must not leave an orchestrator waiting for SIGKILL.
    const hardExit = setTimeout(() => {
      log('shutdown hard deadline reached; exiting', { signal });
      process.exit(1);
    }, 30_000);
    hardExit.unref();

    // Then drain the queues: pause intake, wait for in-flight jobs, force after the
    // deadline. `drainWorkers` reports which of those happened. A rejected drain is
    // logged rather than thrown: skipping the cleanup below would leave Redis and
    // Postgres connections open and the process alive.
    let drained: DrainResult = { drained: 0, timedOut: true };
    try {
      drained = await runtime.shutdown();
    } catch (error) {
      log('queue drain failed; continuing with cleanup', {
        signal,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (drained.timedOut) {
      log('in-flight jobs were abandoned', { signal });
    }

    // The driver is closed after the workers have drained: a pooled SMTP
    // connection must not be torn down under a send that is still in flight.
    try {
      await mailer.close?.();
    } catch (error) {
      log('failed to close the mail driver', { error: String(error) });
    }

    await Promise.allSettled([
      deadLetterQueue.close(),
      emailQueue.close(),
      remindersQueue.close(),
      cleanupQueue.close(),
      notificationsQueue.close(),
      connection.quit(),
      reporter.close(),
      appDatabase.close(),
      ownerDatabase.close(),
      discoveryDatabase.close(),
    ]);

    clearTimeout(hardExit);
    log('shutdown complete', { signal, drained: drained.drained });
    process.exit(drained.timedOut ? 1 : 0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  process.on('unhandledRejection', (reason) => {
    log('unhandled promise rejection', { error: String(reason) });
    // A rejection that reaches here is a bug in a job or a loop. Logged for the
    // local run and reported so it can be counted, not just read.
    reporter.report(reason, { source: 'unhandled_rejection' });
  });
}

void main();

/**
 * A stable 31-bit hash for a job id (P9-T3).
 *
 * BullMQ rejects certain characters in a custom id — a colon in particular, a bug
 * this repository already shipped once through the dead-letter sink. Hashing the
 * one part of the payload that varies keeps the id deterministic (so a retry is a
 * duplicate) and safe for the queue.
 */
function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return hash;
}
