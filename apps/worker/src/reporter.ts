import { scrubSentryEvent } from '@fixflow/shared';
import * as Sentry from '@sentry/node';

/**
 * Error reporting seam (P8-T1, extended in P13-T5).
 *
 * Tests and local runs must not need a Sentry DSN, and a DSN that is wrong must
 * not stop the worker from starting — a queue that does not run because
 * telemetry is misconfigured is a worse outage than the one telemetry exists to
 * detect. So the DSN is optional, absence degrades to the structured logger, and
 * nothing here throws.
 *
 * P13-T5 added the three things an event needs to be useful and safe: a release
 * so a regression is attributable, request/queue tags so it is findable, and a
 * scrubber so the job payload — which contains a recipient's address — does not
 * become a permanent record in a third-party system.
 */

/**
 * The slice of the SDK's transport contract this module needs.
 *
 * Restated structurally because `@sentry/node` does not export `Transport` or the
 * transport option type; importing them from `@sentry/core` would make this
 * package depend on an internal SDK package for no reason but a test seam.
 */
export interface TelemetryTransport {
  send: (envelope: unknown) => PromiseLike<{ statusCode?: number }>;
  flush: (timeout?: number) => PromiseLike<boolean>;
}

/** A factory the SDK calls once, with its transport options. */
type TelemetryTransportFactory = (options: unknown) => TelemetryTransport;
export interface ErrorReporter {
  /**
   * Records a failure.
   *
   * `context` becomes Sentry tags and extras: `queue`, `jobId`, `jobName` and
   * `source` are set as tags because those are what an alert filters on, and the
   * payload is appended as an extra because it is what a human reads afterwards.
   */
  report(error: unknown, context: Record<string, unknown>): void;
  /** Flushes anything buffered. Called on shutdown. */
  close(): Promise<void>;
}

/** Tags Sentry treats as searchable dimensions rather than free text. */
const TAG_KEYS = new Set(['queue', 'jobId', 'jobName', 'tenantId', 'source']);

/** How long shutdown waits for the transport to drain. */
const CLOSE_TIMEOUT_MS = 2_000;

export interface SentryReporterOptions {
  /** Empty or undefined disables reporting. */
  dsn?: string | undefined;
  environment: string;
  release?: string | undefined;
  /**
   * Test seam: a transport that records envelopes instead of POSTing them.
   *
   * The proof that an event is scrubbed has to be taken at the last point before
   * it leaves the process, not at a mocked SDK call.
   */
  transport?: TelemetryTransportFactory | undefined;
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
  const dsn = options.dsn?.trim();

  if (dsn === undefined || dsn === '') {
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
      dsn,
      environment: options.environment,
      ...(options.release === undefined ? {} : { release: options.release }),
      ...(options.transport === undefined ? {} : { transport: options.transport }),
      // Errors only: tracing a background queue needs its own budget and its own
      // sampling decision, and turning it on by default would quietly spend it.
      tracesSampleRate: 0,
      /**
       * What the SDK may collect by itself (P13-T5).
       *
       * A queue's instrumentation records job arguments by default, and this
       * worker's job arguments are mail payloads: a recipient's address, a
       * template's variables, sometimes a signed link.
       */
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        graphQL: { document: false, variables: false },
        databaseQueryData: false,
        queues: false,
        stackFrameVariables: false,
        frameContextLines: 0,
      },
      /** The second line: applied to every event, whatever produced it. */
      beforeSend(event) {
        return scrubSentryEvent(event);
      },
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
        await Sentry.close(CLOSE_TIMEOUT_MS);
      } catch {
        // Shutting down anyway.
      }
    },
  };
}
