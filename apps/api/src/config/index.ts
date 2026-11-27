import { config as loadDotenv } from 'dotenv';

import { loadEnv, type Env } from './env.js';

/**
 * Loads `.env` into `process.env` for local development only.
 *
 * Production configuration comes from the platform's secret store; reading a
 * stray `.env` file there could silently override real settings.
 *
 * `../../.env` is the repository root. One env file there serves the whole
 * workspace, but `pnpm -C apps/api dev` starts this process with the package as
 * its working directory — without the second pair, the same command works from
 * the root and fails here, which is exactly the kind of difference that costs an
 * afternoon.
 */
export function bootstrapEnv(): Env {
  if (process.env['NODE_ENV'] !== 'production') {
    loadDotenv({
      path: ['.env.local', '.env', '../../.env.local', '../../.env'],
      quiet: true,
    });
  }

  return loadEnv(process.env);
}

export type { Env };
export { loadEnv };
