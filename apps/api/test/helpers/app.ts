import request from 'supertest';

import { createApp, type AppEnv } from '../../src/app.js';

import type { Express } from 'express';

/**
 * Builds an app configured for tests.
 *
 * Defaults are deliberately the quiet, hermetic choice: no CORS, no logs. A test
 * that needs a specific origin or a readiness probe passes it explicitly, which
 * keeps each test's intent visible instead of hidden in shared defaults.
 */
export function createTestApp(
  overrides: {
    env?: Partial<AppEnv>;
    readinessChecks?: Parameters<typeof createApp>[0]['readinessChecks'];
    apiPrefix?: string;
  } = {},
): Express {
  return createApp({
    env: {
      nodeEnv: 'test',
      corsOrigins: [],
      silentLogs: true,
      ...overrides.env,
    },
    ...(overrides.readinessChecks ? { readinessChecks: overrides.readinessChecks } : {}),
    ...(overrides.apiPrefix ? { apiPrefix: overrides.apiPrefix } : {}),
  });
}

/** Shorthand for an unauthenticated supertest agent against the app. */
export function agent(app: Express) {
  return request(app);
}

export { request, createApp };
