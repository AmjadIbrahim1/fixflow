import { openDatabase, pingDatabase, type Database } from '@fixflow/db';

import { createApp } from './app.js';
import { bootstrapEnv, type Env } from './config/index.js';
import { createLogger } from './lib/logger.js';
import { SmtpEmailQueue } from './lib/smtp-email-queue.js';
import { AuthService } from './modules/auth/service.js';

import type { ApiDependencies } from './routes/api.js';

/**
 * Builds the module services the app consumes.
 *
 * This is the only place that decides *which* implementation a port gets: a real
 * SMTP sender in development and production, a recording queue in tests. Modules
 * receive what they need and never construct their own infrastructure.
 */
function buildDependencies(
  env: Env,
  db: Database,
  logger: ReturnType<typeof createLogger>,
): ApiDependencies {
  const emailQueue = new SmtpEmailQueue({
    host: env.SMTP_HOST ?? '127.0.0.1',
    port: env.SMTP_PORT,
    from: env.MAIL_FROM,
    // Empty strings are what an unset variable looks like in a `.env` file; an
    // SMTP client that receives `auth: { user: '' }` attempts AUTH and fails
    // against a server that wanted none.
    ...(env.SMTP_USER !== undefined && env.SMTP_USER !== ''
      ? { user: env.SMTP_USER }
      : {}),
    ...(env.SMTP_PASSWORD !== undefined && env.SMTP_PASSWORD !== ''
      ? { password: env.SMTP_PASSWORD }
      : {}),
  });

  logger.info(
    { host: env.SMTP_HOST ?? '127.0.0.1', port: env.SMTP_PORT },
    'auth email will be sent over SMTP',
  );

  return {
    auth: new AuthService({
      db,
      emailQueue,
      webBaseUrl: env.WEB_PUBLIC_URL,
    }),
  };
}

/**
 * Process entrypoint.
 *
 * Responsibilities that belong to the *process*, not the app: load and validate
 * configuration, build the dependency graphs, listen, and shut down cleanly.
 * Everything the app itself needs is injected, so `createApp` stays testable
 * without touching real infrastructure.
 */
function main(): void {
  const env = bootstrapEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });

  // The runtime role, not the owner: `fixflow_app` is NOSUPERUSER NOBYPASSRLS,
  // so every query it makes is subject to row-level security.
  const database = openDatabase({
    connectionString: env.DATABASE_URL_APP,
    // An idle connection dropped by a database restart must be a log line, not
    // an uncaught exception. Without this handler the process exits and the
    // orchestrator restarts it into the same failing condition.
    onIdleError: (error) => {
      logger.warn({ err: error }, 'database idle connection error');
    },
  });

  const app = createApp({
    env: {
      nodeEnv: env.NODE_ENV,
      corsOrigins: env.CORS_ORIGINS,
      logLevel: env.LOG_LEVEL,
    },
    trustProxy: true,
    publicBaseUrl: env.API_PUBLIC_URL,
    dependencies: buildDependencies(env, database.db, logger),
    // Docs are useful in development and in a demo deployment, but should be a
    // deliberate choice in production rather than on by default.
    enableDocs: env.NODE_ENV !== 'production' || env.DEMO_MODE,
    // A readiness probe with no checks reports healthy while the database is
    // down, which is worse than having no probe: the orchestrator would keep
    // sending traffic to a process that cannot serve it.
    readinessChecks: {
      database: () => pingDatabase(database.pool),
    },
  });

  const server = app.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT, nodeEnv: env.NODE_ENV }, 'api listening');
  });

  /**
   * Drains in-flight requests before exiting, so a deploy or restart does not
   * cut a response in half. A second signal exits immediately, which is what a
   * stuck shutdown needs.
   */
  let shuttingDown = false;

  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      logger.warn({ signal }, 'second signal received, exiting immediately');
      process.exit(1);
    }
    shuttingDown = true;
    logger.info({ signal }, 'shutdown started');

    // Stop accepting new connections; wait for existing ones.
    server.close((closeError) => {
      // Close the pool even when the HTTP close failed: leaving it open keeps
      // the process alive and turns a bad shutdown into a hang.
      void database.close().finally(() => {
        if (closeError) {
          logger.error({ err: closeError }, 'shutdown failed');
          process.exit(1);
        }
        logger.info('shutdown complete');
        process.exit(0);
      });
    });

    // Do not wait forever on a hung keep-alive connection.
    setTimeout(() => {
      logger.warn('shutdown timed out, forcing exit');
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
    logger.error({ err: reason }, 'unhandled promise rejection');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception, exiting');
    process.exit(1);
  });
}

main();
