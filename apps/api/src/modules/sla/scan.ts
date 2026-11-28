import { runSlaScan, type ScanReport, type SlaScanOptions } from '@fixflow/db';

/**
 * The SLA scan, as the API exposes it (P7-T4).
 *
 * The implementation lives in `@fixflow/db` because the worker needs the same
 * function and must not import from `apps/api` — a worker that depends on the HTTP
 * app is a worker that drags Express, the rate limiter, and every module into its
 * process to run a scheduled query. The API keeps this thin wrapper so its callers
 * (route, test, future manual trigger) import from their own module, not from a
 * package that happens to be a dependency.
 */
export { runSlaScan };
export type { ScanReport, SlaScanOptions };
