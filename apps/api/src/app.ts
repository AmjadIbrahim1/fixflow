import express, { type Express } from 'express';

import { originGuard } from './middleware/csrf.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFoundHandler } from './middleware/not-found.js';
import requestContext, { type RequestContextOptions } from './middleware/request-id-middleware.js';
import { applySecurityMiddleware } from './middleware/security.js';
import { createApiRouter, type ApiDependencies } from './routes/api.js';
import { createDocsRouter } from './routes/docs.js';
import { createHealthRouter, type ReadinessChecks } from './routes/health.js';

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
  /** Trust proxy headers. Required behind a reverse proxy or load balancer. */
  trustProxy?: boolean;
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
    trustProxy = false,
    apiPrefix = '/api/v1',
    publicBaseUrl,
    enableDocs = env.nodeEnv !== 'production',
    dependencies,
  } = options;

  const app = express();

  app.disable('x-powered-by');
  if (trustProxy) {
    app.set('trust proxy', 1);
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
  });

  // After CORS/parsers, before any route: a request from a foreign origin must be
  // refused before it can reach a handler that touches state. Read-only methods
  // pass through, so probes and document fetches are unaffected.
  app.use(originGuard(env.corsOrigins));

  // Probes live outside the versioned prefix: they are infrastructure, not API.
  app.use('/health', createHealthRouter(readinessChecks));

  // Documentation shares the API prefix so the client generator resolves the
  // document at a stable, versioned path.
  if (enableDocs) {
    app.use(apiPrefix, createDocsRouter(publicBaseUrl ?? apiPrefix));
  }

  app.use(apiPrefix, createApiRouter(dependencies));

  app.use(notFoundHandler);
  app.use(errorHandler({ nodeEnv: env.nodeEnv }));

  return app;
}
