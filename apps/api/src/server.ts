import { openDatabase, pingDatabase, type Database } from '@fixflow/db';

import { createApp } from './app.js';
import { bootstrapEnv, type Env } from './config/index.js';
import { createLogger } from './lib/logger.js';
import { RateLimiter } from './lib/rate-limiter.js';
import { createRedisClient } from './lib/redis.js';
import { SmtpEmailQueue } from './lib/smtp-email-queue.js';
import { LocalStorageDriver } from './lib/storage.js';
import { AssetService } from './modules/assets/service.js';
import { AttachmentService } from './modules/attachments/service.js';
import { AuthService } from './modules/auth/service.js';
import { SessionCookie } from './modules/auth/session-cookie.js';
import { SessionStore } from './modules/auth/session-store.js';
import { CategoryService } from './modules/categories/service.js';
import { ActivityService } from './modules/maintenance/activity.js';
import { CommentService } from './modules/maintenance/comments.js';
import { MaintenanceService } from './modules/maintenance/service.js';
import { MembershipService } from './modules/memberships/service.js';
import { OrganizationService } from './modules/organizations/service.js';
import { PropertyService } from './modules/properties/service.js';
import { SlaService } from './modules/sla/service.js';
import { WorkOrderService } from './modules/work-orders/service.js';

import type { ApiDependencies } from './routes/api.js';
import type { Redis } from 'ioredis';

/**
 * Login attempts allowed per client address *and* address per window.
 *
 * Ten in fifteen minutes is loose enough that someone fat-fingering a password
 * does not get blocked, and tight enough that online guessing is pointless. The
 * key includes the account, so one shared office IP cannot lock out a colleague
 * who is trying to sign in to a different account.
 */
const LOGIN_ATTEMPT_LIMIT = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/**
 * Reset requests allowed per client address *and* address per window.
 *
 * Lower than the login limit because every accepted request sends an email: five
 * in fifteen minutes is enough for someone who mistyped their address twice, and
 * far too few to use the endpoint as a mail relay.
 */
const RESET_REQUEST_LIMIT = 5;
const RESET_WINDOW_MS = 15 * 60 * 1000;

/**
 * Requests a single member may create per minute (edgeCases Q39).
 *
 * Five is deliberately low: a person raising six maintenance issues inside sixty
 * seconds is either clicking a broken button or abusing the endpoint, and both
 * cases want a 429 rather than six queued emails. The limit is per *membership*,
 * so a shared office or a family tablet does not lock out a colleague.
 */
const REQUEST_CREATE_LIMIT = 5;
const REQUEST_CREATE_WINDOW_MS = 60 * 1000;

interface Infrastructure {
  dependencies: ApiDependencies;
  /** Kept so the readiness probe and shutdown can reach the connection. */
  redis: Redis;
}

/**
 * Builds the module services the app consumes.
 *
 * This is the only place that decides *which* implementation a port gets: a real
 * SMTP sender in development and production, a recording queue in tests. Modules
 * receive what they need and never construct their own infrastructure.
 */
function buildInfrastructure(
  env: Env,
  db: Database,
  logger: ReturnType<typeof createLogger>,
): Infrastructure {
  const emailQueue = new SmtpEmailQueue({
    host: env.SMTP_HOST ?? '127.0.0.1',
    port: env.SMTP_PORT,
    from: env.MAIL_FROM,
    // Empty strings are what an unset variable looks like in a `.env` file; an
    // SMTP client that receives `auth: { user: '' }` attempts AUTH and fails
    // against a server that wanted none.
    ...(env.SMTP_USER !== undefined && env.SMTP_USER !== '' ? { user: env.SMTP_USER } : {}),
    ...(env.SMTP_PASSWORD !== undefined && env.SMTP_PASSWORD !== ''
      ? { password: env.SMTP_PASSWORD }
      : {}),
  });

  logger.info(
    { host: env.SMTP_HOST ?? '127.0.0.1', port: env.SMTP_PORT },
    'auth email will be sent over SMTP',
  );

  // One connection for sessions and rate limiting. Redis is single-threaded per
  // connection but ioredis multiplexes pipelined commands, so a second socket
  // would double the failure surface without adding throughput.
  const redis = createRedisClient(env.REDIS_URL, logger);

  const sessions = new SessionStore(redis, { ttlSeconds: env.SESSION_TTL_SECONDS });

  const sessionCookie = new SessionCookie({
    name: env.SESSION_COOKIE_NAME,
    secret: env.SESSION_SECRET,
    // Secure in production only: a `Secure` cookie is silently dropped over
    // plain-HTTP localhost, which would make `pnpm dev` look broken.
    secure: env.NODE_ENV === 'production',
    maxAgeSeconds: env.SESSION_TTL_SECONDS,
  });

  return {
    redis,
    dependencies: {
      sessionCookie,
      organizations: new OrganizationService({ db, sessions }),
      memberships: new MembershipService({
        db,
        sessions,
        emailQueue,
        webBaseUrl: env.WEB_PUBLIC_URL,
      }),
      properties: new PropertyService({ db }),
      assets: new AssetService({ db }),
      attachments: new AttachmentService({
        db,
        // Local disk for development; the R2 driver replaces this at deploy time
        // (P13) without touching a single call site above the interface.
        storage: new LocalStorageDriver({
          root: env.STORAGE_LOCAL_DIR,
          secret: env.SESSION_SECRET,
          baseUrl: env.API_PUBLIC_URL,
        }),
      }),
      categories: new CategoryService({ db }),
      workOrders: new WorkOrderService({ db }),
      sla: new SlaService({ db }),
      comments: new CommentService({ db }),
      activity: new ActivityService({ db }),
      maintenance: new MaintenanceService({
        db,
        createLimiter: new RateLimiter(redis, {
          name: 'request.create',
          limit: REQUEST_CREATE_LIMIT,
          windowMs: REQUEST_CREATE_WINDOW_MS,
        }),
      }),
      auth: new AuthService({
        db,
        emailQueue,
        sessions,
        webBaseUrl: env.WEB_PUBLIC_URL,
        loginLimiter: new RateLimiter(redis, {
          name: 'auth.login',
          limit: LOGIN_ATTEMPT_LIMIT,
          windowMs: LOGIN_WINDOW_MS,
        }),
        resetLimiter: new RateLimiter(redis, {
          name: 'auth.reset',
          limit: RESET_REQUEST_LIMIT,
          windowMs: RESET_WINDOW_MS,
        }),
        // A verification mail triggered by an unverified login must not change
        // the response, but its failure must still be visible somewhere.
        onBackgroundError: (error, context) => {
          logger.warn({ err: error, context }, 'background task failed');
        },
      }),
    },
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

  const infrastructure = buildInfrastructure(env, database.db, logger);

  const app = createApp({
    env: {
      nodeEnv: env.NODE_ENV,
      corsOrigins: env.CORS_ORIGINS,
      logLevel: env.LOG_LEVEL,
    },
    trustProxy: true,
    publicBaseUrl: env.API_PUBLIC_URL,
    dependencies: infrastructure.dependencies,
    // Docs are useful in development and in a demo deployment, but should be a
    // deliberate choice in production rather than on by default.
    enableDocs: env.NODE_ENV !== 'production' || env.DEMO_MODE,
    // A readiness probe with no checks reports healthy while the database is
    // down, which is worse than having no probe: the orchestrator would keep
    // sending traffic to a process that cannot serve it. Redis is checked too:
    // without it no one can log in and no attempt can be counted.
    readinessChecks: {
      database: () => pingDatabase(database.pool),
      redis: async () => {
        await infrastructure.redis.ping();
      },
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
      // Close the pool and the Redis socket even when the HTTP close failed:
      // leaving either open keeps the process alive and turns a bad shutdown
      // into a hang.
      void Promise.allSettled([database.close(), infrastructure.redis.quit()]).then(() => {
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
