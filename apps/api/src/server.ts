import { createServer } from 'node:http';

import { openDatabase, pingDatabase, type Database } from '@fixflow/db';
import { createAdapter } from '@socket.io/redis-adapter';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

import { createApp } from './app.js';
import { bootstrapEnv, type Env } from './config/index.js';
import { createLogger } from './lib/logger.js';
import { PdfBrowser } from './lib/pdf-browser.js';
import { createQueueDepthSource, measureQueueBacklog } from './lib/queue-depth.js';
import { createJobQueue, type JobQueue } from './lib/queue.js';
import { RateLimiter } from './lib/rate-limiter.js';
import { createRedisClient } from './lib/redis.js';
import { createApiSentryReporter } from './lib/sentry.js';
import { createStorageDriver, resolveStorageRoot } from './lib/storage.js';
import { TenantCache } from './lib/tenant-cache.js';
import { AssetService } from './modules/assets/service.js';
import { AttachmentService } from './modules/attachments/service.js';
import { AuthService } from './modules/auth/service.js';
import { SessionCookie } from './modules/auth/session-cookie.js';
import { SessionStore } from './modules/auth/session-store.js';
import { BillingService } from './modules/billing/service.js';
import { CategoryService } from './modules/categories/service.js';
import { SandboxService } from './modules/demo/service.js';
import { InvitationService } from './modules/invitations/service.js';
import { ActivityService } from './modules/maintenance/activity.js';
import { CommentService } from './modules/maintenance/comments.js';
import { MaintenanceService } from './modules/maintenance/service.js';
import { MembershipService } from './modules/memberships/service.js';
import { createQueuedEmailQueue } from './modules/notifications/email/queued-email-queue.js';
import { createNotificationScheduler } from './modules/notifications/producer.js';
import { NotificationService } from './modules/notifications/service.js';
import { OrganizationService } from './modules/organizations/service.js';
import { OrganizationSettingsService } from './modules/organizations/settings.js';
import { PreventiveService } from './modules/preventive/service.js';
import { PropertyService } from './modules/properties/service.js';
import { DashboardService } from './modules/reports/dashboard.js';
import { CsvExportService } from './modules/reports/export-csv.js';
import { PdfExportService } from './modules/reports/export-pdf.js';
import { RoleService } from './modules/roles/service.js';
import { SlaService } from './modules/sla/service.js';
import { VendorService } from './modules/vendors/service.js';
import { WorkOrderService } from './modules/work-orders/service.js';
import { noopRealtimeEmitter, type RealtimeEmitter } from './realtime/emitter.js';
import { attachRealtime } from './realtime/socket-server.js';
import { RealtimeTicketStore } from './realtime/tickets.js';

import type { ApiDependencies } from './routes/api.js';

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
 * Registrations allowed per client address per window.
 *
 * Registration is the only unauthenticated write of a user row, and each one
 * spends an Argon2id hash plus a queued verification email — a CPU sink and a
 * mail relay if left open. Five in an hour is more than a household, an office or
 * a shared NAT ever needs to sign up with, and far short of anyone's abuse budget.
 * It cannot be keyed on the address instead of the client: every request carries
 * a different address, which is exactly what an abuser sends.
 */
const REGISTER_LIMIT = 5;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;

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

/**
 * Sandboxes one address may start per hour (P13-T6 / edge Q100).
 *
 * Three, not three hundred: the abuse this stops is a script filling the database
 * with tenants, while a person showing the demo to a colleague reloads a page a
 * couple of times. The budget is per address and per hour, and it is separate
 * from the login limiter so a demo visitor cannot spend a real account's budget.
 */
const SANDBOX_CREATE_LIMIT = 3;
const SANDBOX_WINDOW_MS = 60 * 60 * 1000;

interface Infrastructure {
  dependencies: ApiDependencies;
  /** Kept so the readiness probe and shutdown can reach the connection. */
  redis: Redis;
  /** Producer-side queue handles; closed on shutdown after HTTP drains. */
  jobQueue: JobQueue;
  queueConnection: Redis;
  /** Socket.IO adapter connections: a subscriber cannot issue normal commands. */
  realtimePub: Redis;
  realtimeSub: Redis;
  /** Concrete handles, so the socket server is wired without optional-chain casts. */
  maintenance: MaintenanceService;
  realtimeTickets: RealtimeTicketStore;
  /** Read by the socket handshake to reject a ticket from a revoked session. */
  sessions: SessionStore;
  /**
   * The PDF renderer, held so shutdown can close the browser.
   *
   * A Chromium left running after SIGTERM keeps the container alive until the
   * orchestrator kills it, which turns a clean shutdown into a timeout.
   */
  pdf: PdfBrowser;
}

/**
 * A stable emitter whose target is installed after the socket server exists.
 *
 * The services are built before the HTTP server (the app needs the services), but
 * the emitter only exists once that server does. This forwarder closes the cycle
 * without a service holding a mutable field: services keep one reference for their
 * lifetime, and the composition root swaps what it points at exactly once. Until
 * then it is the no-op emitter, so an early publish is dropped rather than thrown.
 */
function createRealtimeForwarder(): {
  emitter: RealtimeEmitter;
  install: (target: RealtimeEmitter) => void;
} {
  let current: RealtimeEmitter = noopRealtimeEmitter;
  return {
    emitter: {
      publish: (signal) => current.publish(signal),
      evictUser: (userId) => current.evictUser(userId),
    },
    install: (target) => {
      current = target;
    },
  };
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
  realtime: RealtimeEmitter,
): Infrastructure {
  // The worker owns SMTP and rendering. The API only validates and enqueues, so
  // an auth response never waits for a mail server. A dedicated connection is
  // used because BullMQ requires `maxRetriesPerRequest: null`; the session
  // client deliberately sets 1 so a request fails fast instead of hanging.
  const queueConnection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  // An ioredis client emits `error` on the EventEmitter, and an unhandled one takes
  // the process down. BullMQ attaches its own listener only when the first queue is
  // created lazily on first enqueue, so a Redis outage during boot crashed the API.
  // The session client already did this; the queue connection did not.
  queueConnection.on('error', (error: unknown) => {
    logger.error({ err: error }, 'queue redis connection error');
  });
  const jobQueue = createJobQueue(queueConnection);
  const notificationScheduler = createNotificationScheduler({
    queue: jobQueue,
    windowMs: env.NOTIFICATION_BATCH_WINDOW_MS,
    // Sandbox mode accepts the call and queues nothing (edge Q100).
    disabled: env.DEMO_MODE,
  });
  const emailQueue = createQueuedEmailQueue({
    queue: jobQueue,
    // Sandbox mode accepts the call and sends nothing (edgeCases Q100).
    disabled: env.DEMO_MODE,
  });

  logger.info({ demoMode: env.DEMO_MODE }, 'outbound email will be queued for the worker');

  // One connection for sessions and rate limiting. Redis is single-threaded per
  // connection but ioredis multiplexes pipelined commands, so a second socket
  // would double the failure surface without adding throughput.
  const redis = createRedisClient(env.REDIS_URL, logger);

  const sessions = new SessionStore(redis, { ttlSeconds: env.SESSION_TTL_SECONDS });

  /**
   * The tenant-scoped read cache (P9-T1).
   *
   * Built on the session client: it is already required for every authenticated
   * request, and a second connection would only double the failure surface for a
   * cache that must degrade anyway. A cache error is logged and the dashboard
   * computes, so Redis is never a hard dependency of a read.
   */
  const dashboardCache = new TenantCache(redis, {
    onError: (error) => logger.warn({ err: error }, 'dashboard cache unavailable'),
  });

  const sessionCookie = new SessionCookie({
    name: env.SESSION_COOKIE_NAME,
    secret: env.SESSION_SECRET,
    // Secure in production only: a `Secure` cookie is silently dropped over
    // plain-HTTP localhost, which would make `pnpm dev` look broken.
    secure: env.NODE_ENV === 'production',
    maxAgeSeconds: env.SESSION_TTL_SECONDS,
  });

  const maintenance = new MaintenanceService({
    db,
    createLimiter: new RateLimiter(redis, {
      name: 'request.create',
      limit: REQUEST_CREATE_LIMIT,
      windowMs: REQUEST_CREATE_WINDOW_MS,
    }),
    // Sandbox only: a demo tenant has an allowance, a real one does not (Q100).
    ...(env.DEMO_MODE ? { requestQuota: env.SANDBOX_REQUEST_QUOTA } : {}),
    // The email half of a notification is debounced; the in-app row was
    // already written inside the mutation's transaction.
    notifications: notificationScheduler,
    realtime,
    dashboardCache,
    onBackgroundError: (error, context) => {
      logger.warn({ err: error, context }, 'background task failed');
    },
  });

  // One-time tickets for the socket handshake (R14). Shares the session Redis
  // client: tickets are 60-second keys, not a second failure surface.
  const realtimeTickets = new RealtimeTicketStore(redis);

  // The Socket.IO Redis adapter needs a pub and a sub connection of its own: a
  // client in subscriber mode cannot issue ordinary commands. They are created
  // here so shutdown can quit them alongside the rest.
  const realtimePub = redis.duplicate();
  const realtimeSub = redis.duplicate();
  for (const [name, client] of [
    ['realtime-pub', realtimePub],
    ['realtime-sub', realtimeSub],
  ] as const) {
    client.on('error', (error: unknown) => {
      logger.error({ err: error, client: name }, 'realtime redis connection error');
    });
  }

  /**
   * One storage driver for the process (P5-T4, P9-T3, P13-T4).
   *
   * The factory reads the same configuration for the API and the worker, so the
   * two processes cannot disagree about where an uploaded file or a queued export
   * lives. With `STORAGE_DRIVER=r2` the driver is the S3-compatible R2 client; the
   * schema refuses the value unless all four R2 settings are present. The local
   * root is still anchored to the workspace file, because the API serves the link
   * and the worker writes the file from different directories.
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
          root: resolveStorageRoot(env.STORAGE_LOCAL_DIR, import.meta.url),
          secret: env.SESSION_SECRET,
          baseUrl: env.API_PUBLIC_URL,
        },
  );

  /**
   * The PDF renderer (P9-T4).
   *
   * Built here but not started: Chromium launches on the first report, so a server
   * that never prints one pays nothing, and `PDF_BROWSER_PATH` is only consulted at
   * that moment. A deployment with no browser answers `503 PDF_UNAVAILABLE` and
   * logs why, instead of failing at boot for a feature nobody asked for yet.
   */
  const pdf = new PdfBrowser({
    executablePath: env.PDF_BROWSER_PATH,
    maxConcurrent: env.PDF_MAX_CONCURRENCY,
    onError: (error, context) => {
      logger.warn({ err: error, context }, 'pdf renderer unavailable');
    },
  });

  /**
   * The roster, one instance shared by the membership routes and the invitation
   * module (P10-T2). Invitations do not keep their own copy of "may this caller
   * manage members": they ask this service, so the two surfaces cannot disagree.
   */
  const memberships = new MembershipService({
    db,
    sessions,
    emailQueue,
    webBaseUrl: env.WEB_PUBLIC_URL,
    realtime,
  });

  return {
    redis,
    jobQueue,
    queueConnection,
    realtimePub,
    realtimeSub,
    maintenance,
    realtimeTickets,
    sessions,
    pdf,

    dependencies: {
      sessionCookie,
      organizations: new OrganizationService({ db, sessions }),
      /**
       * The tenant's own settings (P10-T3). It shares the session store with the
       * roster so deleting an organization and suspending a member sign people out
       * the same way, and the realtime emitter so a live socket does not outlast
       * the workspace it was opened against.
       */
      organizationSettings: new OrganizationSettingsService({ db, sessions, realtime }),
      memberships,
      // Invitations reuse the membership service for authority: the roster and
      // the invitation list answer to the same `member.manage`, so they load the
      // caller's grants through the same code (P10-T2).
      invitations: new InvitationService({
        db,
        members: memberships,
        emailQueue,
        webBaseUrl: env.WEB_PUBLIC_URL,
      }),
      properties: new PropertyService({ db }),
      assets: new AssetService({ db }),
      attachments: new AttachmentService({
        db,
        /** Shared with the exports so both sign links with the same secret. */
        storage,
      }),
      categories: new CategoryService({ db }),
      workOrders: new WorkOrderService({
        db,
        notifications: notificationScheduler,
        realtime,
        dashboardCache,
        onBackgroundError: (error, context) => {
          logger.warn({ err: error, context }, 'background task failed');
        },
      }),
      sla: new SlaService({ db }),
      // The role editor (P10-T1). Stateless: every read runs inside the caller's
      // tenant transaction, and nothing is cached, so an edit lands on the
      // holder's next request rather than at the next expiry (edgeCases Q20).
      roles: new RoleService({ db, realtime }),
      // Vendors and quotes (P10-T4). Stateless for the same reason; the vendor's
      // own portal resolves its record from the caller's account inside each
      // request, so a re-link takes effect on the next click.
      vendors: new VendorService({ db }),
      // Preventive schedules (P10-T5). It writes the plan; the worker's scan is
      // what turns a due plan into a request, so nothing here waits for a browser.
      preventive: new PreventiveService({ db }),
      /**
       * Billing (P11-T2). The same renderer and storage driver as reports, so the
       * issue snapshot is produced by the one browser and written to the one
       * storage root the process already owns.
       */
      billing: new BillingService({ db, renderer: pdf, storage }),
      // One statement, cached for a minute and invalidated by the writes above.
      reports: new DashboardService({ db, cache: dashboardCache }),
      // The CSV exports share the storage driver with uploads: one storage root,
      // one signing secret, one thing to configure.
      exports: new CsvExportService({
        db,
        storage,
        /**
         * Above the cap the file is a job (edge Q95). No `jobId` is supplied: an
         * export has no natural key — two requests for the same filters a minute
         * apart are two exports, and a caller who wanted the second to collapse into
         * the first would be asking for a stale file.
         */
        enqueue: async (payload) => jobQueue.enqueue('exports', payload),
      }),
      // The same data as a printable sheet: one page of context rather than a file
      // a spreadsheet opens.
      pdf: new PdfExportService({ db, renderer: pdf }),
      // The inbox itself is a read surface; the producers that write to it are
      // wired at their mutation sites (request created, status change, comments,
      // assignments, reminders and the worker's SLA scan).
      notifications: new NotificationService({ db }),
      comments: new CommentService({
        db,
        realtime,
        notifications: notificationScheduler,
        onBackgroundError: (error, context) => {
          logger.warn({ err: error, context }, 'background task failed');
        },
      }),
      activity: new ActivityService({ db }),
      maintenance,
      realtimeTickets,
      /**
       * The sandbox demo (P13-T6). Constructed always, enabled only in demo mode:
       * a deployment that turns `DEMO_MODE` off must answer `404` for
       * `/demo/sandbox`, and an unauthenticated route that creates tenants is not
       * something to leave reachable by accident.
       */
      demo: new SandboxService({
        db,
        enabled: env.DEMO_MODE,
        limiter: new RateLimiter(redis, {
          name: 'demo.sandbox',
          limit: SANDBOX_CREATE_LIMIT,
          windowMs: SANDBOX_WINDOW_MS,
        }),
        requestQuota: env.SANDBOX_REQUEST_QUOTA,
      }),
      auth: new AuthService({
        db,
        emailQueue,
        sessions,
        webBaseUrl: env.WEB_PUBLIC_URL,
        realtime,
        // The same flag the sandbox surface uses: a demo visitor must be able to
        // register without an inbox (P13-T12).
        demoMode: env.DEMO_MODE,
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
        registerLimiter: new RateLimiter(redis, {
          name: 'auth.register',
          limit: REGISTER_LIMIT,
          windowMs: REGISTER_WINDOW_MS,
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

  /**
   * Error reporting (P13-T5).
   *
   * Built before anything that can fail, so a boot-time throw reaches the same
   * sink as a request-time one. `enabled: false` is the local default: no DSN
   * means the structured logs are the record, and nothing else changes.
   */
  const telemetry = createApiSentryReporter({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT,
    release: env.RELEASE_VERSION,
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,
    // A demo visitor's errors are tagged so they never look like production's.
    ...(env.DEMO_MODE ? { tags: { demo: 'true' } } : {}),
  });
  logger.info(
    {
      errorReporting: telemetry.enabled ? 'sentry' : 'logs-only',
      environment: env.SENTRY_ENVIRONMENT,
      release: env.RELEASE_VERSION ?? null,
    },
    'observability configured',
  );

  const realtimeForwarder = createRealtimeForwarder();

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

  const infrastructure = buildInfrastructure(env, database.db, logger, realtimeForwarder.emitter);

  /**
   * The queue backlog probe (P13-T5).
   *
   * The API owns the producer side of every queue, so it knows the same Redis
   * the worker consumes from. Reading a count is a `LLEN`-class command against
   * a connection the process already has; opening a queue handle per name is
   * deferred to the first probe because an idle deployment never calls one.
   */
  const queueDepth = createQueueDepthSource((name) => {
    const queue = new Queue(name, { connection: infrastructure.queueConnection });
    return {
      getJobCounts: () => queue.getJobCounts('waiting', 'delayed', 'active', 'failed'),
      close: () => queue.close(),
    };
  });

  const app = createApp({
    env: {
      nodeEnv: env.NODE_ENV,
      corsOrigins: env.CORS_ORIGINS,
      logLevel: env.LOG_LEVEL,
    },
    // The number of proxies actually in front of this process. `true` would tell
    // Express to believe any `X-Forwarded-For`, and the login limiter keys on
    // `req.ip` — so a client could reset its own bucket by inventing an address.
    trustProxy: env.TRUST_PROXY_HOPS,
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
    // A genuine 5xx reaches Sentry with the request id the client was given, so
    // a bug report quoting that id finds the event and the log line together.
    reportUnexpectedError: (error, context) => telemetry.captureException(error, context),
    queueBacklog: {
      read: () => measureQueueBacklog(queueDepth.source, env.QUEUE_BACKLOG_ALERT_THRESHOLD),
    },
  });

  // Socket.IO upgrades the same HTTP server the REST API listens on: one port,
  // one TLS certificate, and `/socket.io` cannot drift from the API's origin.
  const server = createServer(app);

  const realtime = attachRealtime({
    httpServer: server,
    tickets: infrastructure.realtimeTickets,
    isSessionLive: async (sessionId) => (await infrastructure.sessions.read(sessionId)) !== null,
    // The socket's request-room authorisation is the REST visibility rule.
    canViewRequest: (principal, requestId) =>
      infrastructure.maintenance.canView(principal, requestId),
    logger,
    corsOrigins: env.CORS_ORIGINS,
    // Cross-process delivery: the worker's `sla.breached` reaches this server's
    // clients through the shared Redis channel, and an eviction issued by one API
    // instance disconnects sockets held by another.
    configureAdapter: (io) => {
      io.adapter(createAdapter(infrastructure.realtimePub, infrastructure.realtimeSub));
    },
  });

  // From here on, a service publish reaches a socket. Before this line it was
  // dropped by the no-op emitter, which is why a boot-time publish is not an error.
  realtimeForwarder.install(realtime.emitter);

  server.listen(env.API_PORT, () => {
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

    // Close the sockets and the HTTP server they upgraded. `io.close()` closes
    // the server too, so it replaces `server.close()` rather than following it.
    void (async () => {
      const closeError = await realtime.close().then(
        () => null,
        (error: unknown) => error,
      );

      // Close the pool, Redis sockets and queue producer even when the HTTP
      // close failed: leaving any of them open keeps the process alive and turns
      // a bad shutdown into a hang.
      const closeQueue = async (): Promise<void> => {
        await infrastructure.jobQueue.close();
        await infrastructure.queueConnection.quit();
      };

      await Promise.allSettled([
        database.close(),
        infrastructure.redis.quit(),
        infrastructure.realtimePub.quit(),
        infrastructure.realtimeSub.quit(),
        closeQueue(),
        infrastructure.pdf.close(),
        queueDepth.close(),
        telemetry.close(),
      ]);

      if (closeError !== null) {
        logger.error({ err: closeError }, 'shutdown failed');
        process.exit(1);
      }
      logger.info('shutdown complete');
      process.exit(0);
    })();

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
    // Reported, not swallowed: a rejection that reaches here is a bug, and one
    // that only appears in a log nobody reads is the bug still running.
    telemetry.captureException(reason);
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception, exiting');
    telemetry.captureException(error);
    // The buffer is flushed before the process leaves: the event describing the
    // crash is the one an operator needs, and an exit discards it.
    void telemetry.close().finally(() => process.exit(1));
  });
}

main();
