import express, { type Express } from 'express';

import { originGuard } from './middleware/csrf.js';
import { errorHandler, type FailureContext } from './middleware/error-handler.js';
import { notFoundHandler } from './middleware/not-found.js';
import requestContext, { type RequestContextOptions } from './middleware/request-id-middleware.js';
import { applySecurityMiddleware } from './middleware/security.js';
import { createApiRouter, type ApiDependencies } from './routes/api.js';
import { createDocsRouter } from './routes/docs.js';
import {
  createHealthRouter,
  type QueueBacklogProbe,
  type ReadinessChecks,
} from './routes/health.js';

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  corsOrigins: string[];
  logLevel?: RequestContextOptions['level'];
  /** Discard logs. Tests asserting on HTTP behaviour set this. */
  silentLogs?: boolean;
}

export interface AppOptions {
  env: AppEnv;
  /** Dependency probes for `/health/ready`. Injected so tests stay hermetic. */
  readinessChecks?: ReadinessChecks;
  /**
   * Reverse proxies in front of this process, as a hop count.
   *
   * `0` — the default — trusts nothing. `true` would make Express believe any
   * `X-Forwarded-For`, and the login limiter keys on `req.ip`: a client could then
   * reset its own bucket by inventing an address per attempt.
   */
  trustProxy?: number;
  /** Mount the API under this prefix. Defaults to `/api/v1`. */
  apiPrefix?: string;
  /** Public base URL recorded in the OpenAPI `servers` entry. */
  publicBaseUrl?: string;
  /** Serve `/openapi.json` and `/docs`. Off in production by default. */
  enableDocs?: boolean;
  /**
   * Module services built by the composition root (`server.ts`). Absent in tests
   * that only exercise transport behaviour; see `ApiDependencies`.
   */
  dependencies?: ApiDependencies;
  /**
   * Reports a genuine server fault to telemetry (P13-T5). Injected by
   * `server.ts`; absent in tests means reporting is off, which is what a test
   * suite wants.
   */
  reportUnexpectedError?: (error: unknown, context: FailureContext) => void;
  /**
   * The queue backlog probe behind `/health/queues` (P13-T5). Absent means the
   * route is not mounted — a test app has no queues.
   */
  queueBacklog?: QueueBacklogProbe;
}

/**
 * Builds the Express application.
 *
 * Free of side effects: listening, signal handling, and real DB connections live
 * in `server.ts`, so tests mount the app directly under supertest.
 *
 * Middleware order is load-bearing:
 * request context → security/parsers → API routes → 404 → error handler.
 * The error handler must be last to catch everything before it.
 */
export function createApp(options: AppOptions): Express {
  const {
    env,
    readinessChecks = {},
    trustProxy = 0,
    apiPrefix = '/api/v1',
    publicBaseUrl,
    enableDocs = env.nodeEnv !== 'production',
    dependencies,
  } = options;

  const app = express();

  app.disable('x-powered-by');
  if (trustProxy > 0) {
    // The hop count, not `1` and not `true`: `app.set('trust proxy', 1)` would
    // still trust the leftmost client-supplied header when two proxies are in
    // front, and `true` trusts all of them.
    app.set('trust proxy', trustProxy);
  }

  app.use(
    requestContext({
      ...(env.logLevel ? { level: env.logLevel } : {}),
      ...(env.silentLogs ? { silent: true } : {}),
    }),
  );

  applySecurityMiddleware(app, {
    corsOrigins: env.corsOrigins,
    enableHsts: env.nodeEnv === 'production',
    // Before the body parsers: a foreign origin must be refused without this
    // process buffering its payload, and without answering a parse error for a
    // request it was never going to serve. Read-only methods pass through, so
    // probes and document fetches are unaffected.
    beforeBodyParsers: (target) => {
      target.use(originGuard(env.corsOrigins));
    },
  });

  // Probes live outside the versioned prefix: they are infrastructure, not API.
  app.use('/health', createHealthRouter(readinessChecks, options.queueBacklog));

  // Documentation shares the API prefix so the client generator resolves the
  // document at a stable, versioned path.
  if (enableDocs) {
    app.use(apiPrefix, createDocsRouter(publicBaseUrl ?? apiPrefix));
  }

  app.use(apiPrefix, createApiRouter(dependencies));

  app.use(notFoundHandler);
  app.use(
    errorHandler({
      nodeEnv: env.nodeEnv,
      ...(options.reportUnexpectedError === undefined
        ? {}
        : { reportError: options.reportUnexpectedError }),
    }),
  );

  return app;
}
