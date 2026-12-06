/**
 * What a Vite build knew about browser telemetry (2026-12-06).
 *
 * Split out of `lib/sentry.ts` so the app can ask "is telemetry configured?"
 * without importing `@sentry/react`. That import was the single largest
 * contributor to the entry bundle, and every visitor paid for it — including the
 * ones on a build with no DSN, where the SDK can never do anything.
 *
 * `import.meta.env` values are baked in at **build** time, which is why this is
 * a pure function over them and not a runtime configuration lookup: a DSN
 * supplied at runtime could not reach the bundle anyway.
 */

/** What the build knew about telemetry. */
export interface WebSentryEnv {
  /** Absent or empty disables reporting. */
  dsn?: string | undefined;
  /** `production`, `preview`, `development`: the Sentry environment dimension. */
  environment: string;
  /** Tagged on every event so a regression is attributable to a release. */
  release?: string | undefined;
  /** Errors only by default. */
  tracesSampleRate?: number;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Reads the build-time values, treating an empty string as absent. */
export function readWebSentryEnv(): WebSentryEnv {
  const env = import.meta.env;

  const dsn = stringValue(env['VITE_SENTRY_DSN']);
  const release = stringValue(env['VITE_RELEASE_VERSION']);

  const rawRate = env['VITE_SENTRY_TRACES_SAMPLE_RATE'];
  const parsedRate = typeof rawRate === 'string' ? Number(rawRate) : Number.NaN;
  const tracesSampleRate = Number.isFinite(parsedRate) ? Math.min(1, Math.max(0, parsedRate)) : 0;

  return {
    ...(dsn === undefined ? {} : { dsn }),
    environment: stringValue(env['VITE_SENTRY_ENVIRONMENT']) ?? env.MODE,
    ...(release === undefined ? {} : { release }),
    tracesSampleRate,
  };
}

/** What a call site knows about a failure: the route, the status, the request id. */
export interface WebFailureContext {
  route?: string;
  /** The HTTP status, when the failure was a response rather than a crash. */
  status?: number;
  /** The API's `requestId`, so the browser event and the server event are one incident. */
  requestId?: string;
}
