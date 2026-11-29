import { openDatabase, runSlaScan } from '@fixflow/db';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';

import { BullMqDeadLetterSink } from './dead-letter.js';
import { createLogger } from './logger.js';
import { cleanupProcessor } from './processors/cleanup.js';
import { DEAD_LETTER_QUEUE, QUEUE_NAMES } from './queues.js';
import { createErrorReporter } from './reporter.js';
import { createWorkerRuntime } from './runtime.js';
import { startScanLoop } from './scan-loop.js';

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

/**
 * Configuration, validated before anything connects.
 *
 * The database URLs are required; everything with a sensible default has one, and
 * the Sentry DSN is optional on purpose — a worker that refuses to start because
 * telemetry is misconfigured is a worse outage than the one telemetry exists to
 * find.
 */
const envSchema = z.object({
  /** Runtime role: RLS applies to every tenant-scoped statement. */
  DATABASE_URL_APP: z.string().min(1, 'DATABASE_URL_APP is required'),
  /**
   * Owner role, used only to discover which tenants have due clocks: a scoped read
   * without a tenant correctly returns nothing, so discovery cannot go through the
   * app role.
   */
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** Required from P8: the queues live here. */
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Jobs one queue's worker runs concurrently. */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().max(50).default(5),
  /** Absent disables error reporting. */
  SENTRY_DSN: z.string().url().optional(),
  /** Stamped on Sentry events so a regression is attributable to a release. */
  RELEASE_VERSION: z.string().optional(),
});

function loadEnv(): z.infer<typeof envSchema> {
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
    environment: env.NODE_ENV,
    release: env.RELEASE_VERSION,
  });

  const appDatabase = openDatabase({
    connectionString: env.DATABASE_URL_APP,
    onIdleError: (error) => {
      log('database idle connection error', { error: String(error) });
    },
  });

  const ownerDatabase = openDatabase({ connectionString: env.DATABASE_URL });

  /**
   * BullMQ takes ownership of the connection's blocking reads, so
   * `maxRetriesPerRequest` must be null: a command that is retried forever is
   * correct here and wrong everywhere else.
   */
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });

  const deadLetterQueue = new Queue(DEAD_LETTER_QUEUE, { connection });
  const deadLetter = new BullMqDeadLetterSink(deadLetterQueue);

  /**
   * Handlers registered so far.
   *
   * The queue *contracts* for all seven queues exist in `queues.ts` and the API can
   * already enqueue them. Only the ones with a real handler consume here: a queue
   * with no worker is a backlog that waits for its consumer, which is recoverable;
   * a worker with a stub handler would dead-letter every job the moment a producer
   * was wired up, which is not.
   */
  const processors = [cleanupProcessor];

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
        ownerDb: ownerDatabase.db,
      }),
    log,
    onError: (error) => {
      log('sla scan failed', { error: String(error) });
    },
  });

  // The first tick runs immediately: a worker that was down has a backlog, and
  // waiting a full interval to start clearing it is a minute of avoidable overdue.
  void loop.tick();

  log('worker started', {
    scanIntervalMs: SCAN_INTERVAL_MS,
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

    // Then drain the queues: pause intake, wait for in-flight jobs, force after the
    // deadline. `drainWorkers` reports which of those happened.
    const drained = await runtime.shutdown();
    if (drained.timedOut) {
      log('in-flight jobs were abandoned', { signal });
    }

    await Promise.allSettled([
      deadLetterQueue.close(),
      connection.quit(),
      reporter.close(),
      appDatabase.close(),
      ownerDatabase.close(),
    ]);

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
  });
}

void main();
