import { config as loadDotenv } from 'dotenv';

import { loadEnv, type Env } from './env.js';

/**
 * Loads `.env` into `process.env` for local development only.
 *
 * Production configuration comes from the platform's secret store; reading a
 * stray `.env` file there could silently override real settings.
 */
export function bootstrapEnv(): Env {
  if (process.env['NODE_ENV'] !== 'production') {
    loadDotenv({ path: ['.env.local', '.env'], quiet: true });
  }

  return loadEnv(process.env);
}

export type { Env };
export { loadEnv };
