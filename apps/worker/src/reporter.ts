import * as Sentry from '@sentry/node';

/**
 * Error reporting seam (P8-T1).
 *
 * Tests and local runs must not need a Sentry DSN, and a DSN that is wrong must
 * not stop the worker from starting — a queue that does not run because
 * telemetry is misconfigured is a worse outage than the one telemetry exists to
 * detect. So the DSN is optional, absence degrades to the structured logger, and
 * nothing here throws.
 */
export interface ErrorReporter {
  /**
   * Records a failure.
   *
   * `context` becomes Sentry tags and extras: `queue`, `jobId` and `jobName` are
   * set as tags because those are what an alert filters on, and the payload is
   * appended as an extra because it is what a human reads afterwards.
   */
  report(error: unknown, context: Record<string, unknown>): void;
  /** Flushes anything buffered. Called on shutdown. */
  close(): Promise<void>;
}

/** Tags Sentry treats as searchable dimensions rather than free text. */
const TAG_KEYS = new Set(['queue', 'jobId', 'jobName', 'tenantId']);

export interface SentryReporterOptions {
  /** Empty or undefined disables reporting. */
  dsn?: string | undefined;
  environment: string;
  release?: string | undefined;
}

/**
 * Returns a reporter that sends to Sentry when `dsn` is set.
 *
 * `Sentry.init` is called lazily, on the first report, rather than at
 * construction: a worker that never fails should not hold a transport open, and
 * initialising at import time would make merely importing this module a side
 * effect.
 */
export function createErrorReporter(options: SentryReporterOptions): ErrorReporter {
  if (options.dsn === undefined || options.dsn.trim() === '') {
    return {
      report: () => {
        // Intentionally empty: the caller also logs. A no-op keeps every call
        // site free of `if (reporter !== null)`.
      },
      close: () => Promise.resolve(),
    };
  }

  let initialised = false;

  const ensureInitialised = (): void => {
    if (initialised) return;
    initialised = true;
    Sentry.init({
      dsn: options.dsn,
      environment: options.environment,
      ...(options.release === undefined ? {} : { release: options.release }),
      // Errors only: tracing a background queue needs its own budget and its own
      // sampling decision, and turning it on by default would quietly spend it.
      tracesSampleRate: 0,
    });
  };

  return {
    report(error, context) {
      try {
        ensureInitialised();

        const tags: Record<string, string> = {};
        const extra: Record<string, unknown> = {};

        for (const [key, value] of Object.entries(context)) {
          if (TAG_KEYS.has(key) && typeof value === 'string') {
            tags[key] = value;
          } else {
            extra[key] = value;
          }
        }

        Sentry.captureException(error, { tags, extra });
      } catch (reportingError) {
        // Telemetry must never be the reason a job fails.
        console.error('[worker] failed to report error to Sentry', reportingError);
      }
    },

    async close() {
      if (!initialised) return;
      try {
        await Sentry.close(2_000);
      } catch {
        // Shutting down anyway.
      }
    },
  };
}
