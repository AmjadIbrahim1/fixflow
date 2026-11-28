import { openDatabase, runSlaScan } from '@fixflow/db';
import { z } from 'zod';

import { startScanLoop } from './scan-loop.js';

/**
 * Worker process entrypoint (P7-T4).
 *
 * Today the worker's only job is the SLA scan. It is a separate process from the API
 * for the same reason every background job is: a slow pass must not compete with
 * request handling, and a scan that fails must not take the HTTP server with it.
 * BullMQ processors join this process in P8; the structure here — validate config,
 * build infrastructure, start loops, shut down cleanly — is what they plug into.
 */

/** How often the scan looks for due clocks. */
const SCAN_INTERVAL_MS = 60_000;

/**
 * Configuration, validated before anything connects.
 *
 * The worker deliberately does **not** import the API's env module: it needs two
 * database URLs and nothing else, and importing the API's schema would make every
 * mail setting a required variable for a process that sends no mail.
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

function log(message: string, detail?: Record<string, unknown>): void {
  // Structured enough to grep, and no dependency for a process this small. P8's
  // queue brings Pino in when the worker starts doing more than one thing.
  //
  // `console.warn` rather than `console.log`: the repo's lint rule allows only
  // `warn`/`error` on the console, on the reasoning that stdout belongs to the
  // logger. This *is* the logger for now, and a container captures both streams, so
  // routing through `warn` keeps the rule meaningful for everyone else instead of
  // carving an exception for one file.
  console.warn(JSON.stringify({ level: 'info', message, ...detail }));
}

function main(): void {
  const env = loadEnv();

  const appDatabase = openDatabase({
    connectionString: env.DATABASE_URL_APP,
    onIdleError: (error) => {
      log('database idle connection error', { error: String(error) });
    },
  });

  const ownerDatabase = openDatabase({ connectionString: env.DATABASE_URL });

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

  log('worker started', { scanIntervalMs: SCAN_INTERVAL_MS });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      log('second signal received, exiting immediately', { signal });
      process.exit(1);
    }
    shuttingDown = true;
    log('shutdown started', { signal });

    loop.stop();
    void Promise.allSettled([appDatabase.close(), ownerDatabase.close()]).then(() => {
      log('shutdown complete');
      process.exit(0);
    });

    // A hung close must not become a hang: the orchestrator's next step is a kill.
    setTimeout(() => {
      log('shutdown timed out, forcing exit');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });

  process.on('unhandledRejection', (reason) => {
    log('unhandled promise rejection', { error: String(reason) });
  });
}

main();
