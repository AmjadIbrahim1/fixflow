import { scrubSentryEvent } from '@fixflow/shared';
import * as Sentry from '@sentry/node';

/**
 * Error reporting for the API (P13-T5).
 *
 * Two rules shape this module:
 *
 * 1. **A missing DSN is a supported state.** Telemetry is an operations tool,
 *    not a prerequisite for serving traffic; absent configuration degrades to
 *    the structured logger, which already carries the request id. A process that
 *    refuses to start because Sentry is misconfigured turns a monitoring outage
 *    into an application outage.
 * 2. **Nothing that leaves the process is unfiltered.** The SDK is configured to
 *    collect no bodies, no headers, no cookies, no user, and no bound query
 *    parameters, and every event passes through `scrubSentryEvent` anyway. The
 *    option list is the first line; the scrubber is the one that holds when a
 *    future integration collects something the option list does not know about.
 *
 * `captureException` is the only entry point. A request-scoped tag is what makes
 * an event findable: the client's error envelope and every log line carry the
 * same `request_id`, so an engineer starts from the id a user quoted.
 */

/**
 * The slice of the SDK's transport contract this module needs.
 *
 * Restated structurally because `@sentry/node` does not export `Transport` or the
 * transport option type; importing them from `@sentry/core` would make this app
 * depend on an internal SDK package for no reason but a test seam.
 */
export interface TelemetryTransport {
  send: (envelope: unknown) => PromiseLike<{ statusCode?: number }>;
  flush: (timeout?: number) => PromiseLike<boolean>;
}

/** A factory the SDK calls once, with its transport options. */
type TelemetryTransportFactory = (options: unknown) => TelemetryTransport;

/** What an HTTP failure knows about itself at the moment it is reported. */
interface RequestFailureContext {
  /** The correlation id echoed in the response envelope and the log line. */
  requestId?: string;
  method?: string;
  /** The matched path, without a query string. */
  route?: string;
  /** Recorded as an extra; 500 for an unhandled failure. */
  status?: number;
}

export interface ApiSentryOptions {
  /** Empty or undefined disables reporting entirely. */
  dsn?: string | undefined;
  /**
   * `production`, `staging`, `development`: the Sentry environment dimension.
   * Not `NODE_ENV` itself, because a demo deployment runs `NODE_ENV=production`
   * and still wants its events separated from the real one.
   */
  environment: string;
  /** Tagged on every event so a regression is attributable to a release. */
  release?: string | undefined;
  /** Errors only by default; tracing is a separate budget decision. */
  tracesSampleRate?: number;
  /**
   * Tags attached to every event from this process.
   *
   * Demo mode passes `{ demo: 'true' }` so a sandbox visitor's errors are
   * filterable in one click — a portfolio demo's noise must not look like the
   * real deployment's (edgeCases Q100).
   */
  tags?: Record<string, string> | undefined;
  /**
   * Test seam: a transport that records envelopes instead of POSTing them.
   *
   * The alternative — asserting on a mocked SDK — would prove that this module
   * calls a function, not that the event Sentry would send is scrubbed.
   */
  transport?: TelemetryTransportFactory | undefined;
}

export interface ApiSentryReporter {
  /** False when no DSN was supplied; every method is then a no-op. */
  readonly enabled: boolean;
  captureException(error: unknown, context?: RequestFailureContext): void;
  /** Flushes buffered events. Called on shutdown and before a hard exit. */
  close(timeoutMs?: number): Promise<void>;
}

/** How long a shutdown waits for the transport to drain. */
const CLOSE_TIMEOUT_MS = 2_000;

/** Tag names Sentry indexes; everything else is context. */
function tagsFor(context: RequestFailureContext): Record<string, string> {
  const tags: Record<string, string> = {};
  if (context.requestId !== undefined) tags['request_id'] = context.requestId;
  if (context.method !== undefined) tags['http_method'] = context.method;
  if (context.route !== undefined) tags['route'] = context.route;
  return tags;
}

export function createApiSentryReporter(options: ApiSentryOptions): ApiSentryReporter {
  const dsn = options.dsn?.trim();
  if (dsn === undefined || dsn === '') {
    return {
      enabled: false,
      captureException: () => {
        // Intentionally empty: the caller always logs too, and a no-op keeps
        // every call site free of `if (telemetry !== null)`.
      },
      close: () => Promise.resolve(),
    };
  }

  let initialised = false;

  /**
   * `Sentry.init` is deferred to the first report.
   *
   * An API that never fails should not hold a transport open, and — more
   * importantly — importing this module must not be a side effect, because the
   * app is imported by the whole test suite.
   */
  const ensureInitialised = (): void => {
    if (initialised) return;
    initialised = true;

    Sentry.init({
      dsn,
      environment: options.environment,
      ...(options.release === undefined ? {} : { release: options.release }),
      ...(options.tags === undefined ? {} : { initialScope: { tags: options.tags } }),
      tracesSampleRate: options.tracesSampleRate ?? 0,
      ...(options.transport === undefined ? {} : { transport: options.transport }),
      /**
       * What the SDK may collect on its own.
       *
       * Every entry here is data this product would otherwise have to remember
       * not to send: a login body is a password, a cookie is a live session, a
       * header carries a bearer token, a query string carries a storage
       * signature, and a bound SQL parameter carries a resident's address.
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
        /**
         * No source lines around a frame.
         *
         * A context line is a line of this repository's source included in a
         * third-party report — fixtures, string literals, and the occasional
         * value a test wrote into one. The file and line number are what makes a
         * frame actionable; the code around it is not worth shipping.
         */
        frameContextLines: 0,
      },
      /** The second line: applied to every event, including future sources. */
      beforeSend(event) {
        return scrubSentryEvent(event);
      },
    });
  };

  return {
    enabled: true,

    captureException(error, context = {}) {
      try {
        ensureInitialised();

        const tags = tagsFor(context);
        Sentry.captureException(error, {
          ...(Object.keys(tags).length > 0 ? { tags } : {}),
          ...(context.status === undefined ? {} : { extra: { status: context.status } }),
        });
      } catch (reportingError) {
        // Telemetry must never be the reason a request fails.
        console.error('[api] failed to report error to Sentry', reportingError);
      }
    },

    async close(timeoutMs = CLOSE_TIMEOUT_MS) {
      if (!initialised) return;
      try {
        await Sentry.close(timeoutMs);
      } catch {
        // Shutting down anyway.
      }
    },
  };
}
