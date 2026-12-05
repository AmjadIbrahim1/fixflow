import request from 'supertest';

import { createApp, type AppEnv } from '../../src/app.js';

import type { ApiDependencies } from '../../src/routes/api.js';
import type { Express } from 'express';

/**
 * Builds an app configured for tests.
 *
 * Defaults are deliberately the quiet, hermetic choice: no CORS, no logs, no
 * module services. A test that needs an origin, a readiness probe, or a wired
 * module passes it explicitly, which keeps each test's intent visible instead of
 * hidden in shared defaults — and keeps a single definition of "what a test app
 * looks like" instead of one per file.
 */
export function createTestApp(
  overrides: {
    env?: Partial<AppEnv>;
    dependencies?: ApiDependencies;
    readinessChecks?: Parameters<typeof createApp>[0]['readinessChecks'];
    apiPrefix?: string;
    enableDocs?: boolean;
    /** The `/health/queues` probe (P13-T5); absent means the route is unmounted. */
    queueBacklog?: Parameters<typeof createApp>[0]['queueBacklog'];
    /** The telemetry seam (P13-T5); absent means reporting is off. */
    reportUnexpectedError?: Parameters<typeof createApp>[0]['reportUnexpectedError'];
  } = {},
): Express {
  return createApp({
    env: {
      nodeEnv: 'test',
      corsOrigins: [],
      silentLogs: true,
      ...overrides.env,
    },
    ...(overrides.dependencies ? { dependencies: overrides.dependencies } : {}),
    ...(overrides.readinessChecks ? { readinessChecks: overrides.readinessChecks } : {}),
    ...(overrides.apiPrefix ? { apiPrefix: overrides.apiPrefix } : {}),
    ...(overrides.enableDocs !== undefined ? { enableDocs: overrides.enableDocs } : {}),
    ...(overrides.queueBacklog ? { queueBacklog: overrides.queueBacklog } : {}),
    ...(overrides.reportUnexpectedError
      ? { reportUnexpectedError: overrides.reportUnexpectedError }
      : {}),
  });
}

/** Shorthand for an unauthenticated supertest agent against the app. */
export function agent(app: Express) {
  return request(app);
}

export { request, createApp };
