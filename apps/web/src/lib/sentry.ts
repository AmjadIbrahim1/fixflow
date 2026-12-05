import { scrubSentryEvent } from '@fixflow/shared';
import * as Sentry from '@sentry/react';

/**
 * Browser error reporting (P13-T5).
 *
 * The web app is the only process that sees a *user's* failure rather than a
 * server's: a render crash, or an API call that answered 500. Both matter, and
 * both have to be reported the same way — with a request id when one exists, so
 * the browser event and the API event describe one incident.
 *
 * Reporting is off unless `VITE_SENTRY_DSN` was present at **build** time. That
 * is deliberate: a Vite build bakes the value into the bundle, so a DSN supplied
 * at runtime would not reach this code at all, and a build without one must
 * behave exactly like a build with telemetry — no errors, no network calls, no
 * difference in what the user sees.
 *
 * What is never sent: the session cookie (it is `HttpOnly`, so the SDK could not
 * read it anyway), a password typed into a form, a resident's address, and a
 * signed attachment URL's query string. `scrubSentryEvent` is the same function
 * the API and the worker apply, so the three cannot disagree.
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

/**
 * The slice of the SDK's transport contract this module needs.
 *
 * Restated structurally because `@sentry/react` does not export `Transport` or
 * the transport option type; importing them from `@sentry/core` would make the
 * web bundle depend on an internal SDK package for no reason but a test seam.
 */
export interface TelemetryTransport {
  send: (envelope: unknown) => PromiseLike<{ statusCode?: number }>;
  flush: (timeout?: number) => PromiseLike<boolean>;
}

/** A factory the SDK calls once, with its transport options. */
type TelemetryTransportFactory = (options: unknown) => TelemetryTransport;

/** What a failed API call knows about itself. */
export interface WebFailureContext {
  /** The API's correlation id, present on a 5xx envelope. */
  requestId?: string;
  /** The route the failure happened on, so the event has a place. */
  route?: string;
  /** The HTTP status, when the failure was a response rather than a crash. */
  status?: number;
}

export interface WebSentry {
  readonly enabled: boolean;
  captureException(error: unknown, context?: WebFailureContext): void;
  /** Flushes buffered events. Guards `beforeunload`. */
  close(timeoutMs?: number): Promise<void>;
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

/** A reporter that does nothing. The default until `setupSentry` runs. */
const disabledSentry: WebSentry = {
  enabled: false,
  captureException: () => {
    // Intentionally empty: call sites stay free of `if (sentry !== null)`.
  },
  close: () => Promise.resolve(),
};

export interface CreateWebSentryOptions {
  /**
   * Test seam: a transport that records envelopes instead of POSTing them, so
   * the assertion is about the event Sentry would store, not about a call.
   */
  transport?: TelemetryTransportFactory | undefined;
}

export function createWebSentry(
  env: WebSentryEnv,
  options: CreateWebSentryOptions = {},
): WebSentry {
  const dsn = env.dsn?.trim();
  if (dsn === undefined || dsn === '') return disabledSentry;

  let initialised = false;

  /**
   * `Sentry.init` is deferred to the first report.
   *
   * A dashboard that never fails should not open a transport, and a test that
   * imports this module must not have to know that initialising Sentry is a side
   * effect. It also means a DSN that the SDK rejects costs one dropped event
   * rather than a blank page.
   */
  const ensureInitialised = (): boolean => {
    if (initialised) return true;

    try {
      Sentry.init({
        dsn,
        environment: env.environment,
        ...(env.release === undefined ? {} : { release: env.release }),
        tracesSampleRate: env.tracesSampleRate ?? 0,
        ...(options.transport === undefined ? {} : { transport: options.transport }),
        /**
         * What the SDK may collect by itself.
         *
         * In a browser this is the list that matters most: an outgoing request's
         * body is a form with a password in it, a URL query is a signed file
         * link, and autofilled input values sit in the DOM the replay integration
         * would record (replay is not enabled, and this keeps it honest if it
         * ever is).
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
        beforeSend(event) {
          return scrubSentryEvent(event);
        },
      });
      initialised = true;
      return true;
    } catch {
      // Telemetry must never be the reason the app breaks. One failed init means
      // no events for this session, not a blank screen.
      initialised = false;
      return false;
    }
  };

  return {
    enabled: true,

    captureException(error, context = {}) {
      if (!ensureInitialised()) return;

      const tags: Record<string, string> = {};
      if (context.requestId !== undefined) tags['request_id'] = context.requestId;
      if (context.route !== undefined) tags['route'] = context.route;

      try {
        Sentry.captureException(error, {
          ...(Object.keys(tags).length > 0 ? { tags } : {}),
          ...(context.status === undefined ? {} : { extra: { status: context.status } }),
        });
      } catch {
        // Same rule as init: a report is never worth a crash.
      }
    },

    async close(timeoutMs = 2_000) {
      if (!initialised) return;
      try {
        await Sentry.close(timeoutMs);
      } catch {
        // Unloading anyway.
      }
    },
  };
}

/**
 * The reporter the app uses.
 *
 * A module-level handle rather than React context: a route error boundary, a
 * query cache, and a window listener all report, and none of them is inside a
 * component tree that could pass a prop.
 */
let current: WebSentry = disabledSentry;

/** Installs the reporter. Called once from `main.tsx`, after i18n. */
export function setupSentry(env: WebSentryEnv, options: CreateWebSentryOptions = {}): WebSentry {
  current = createWebSentry(env, options);
  return current;
}

/** Reports a crash. A no-op until `setupSentry` has run. */
export function captureException(error: unknown, context?: WebFailureContext): void {
  current.captureException(error, context);
}

/** Flushes buffered events before the page unloads. */
export function closeSentry(): Promise<void> {
  return current.close();
}

/** Restores the disabled reporter. Used by tests so state cannot leak. */
export function resetSentry(): void {
  current = disabledSentry;
}

/** The lowest status that means "the server faulted", not "the request was wrong". */
const SERVER_FAULT_FLOOR = 500;

/**
 * Reports a failed API call, but only a server fault.
 *
 * A 4xx is the form's problem and already shown to the user; a network error is
 * usually an offline laptop; neither belongs in an alert. A 5xx is the one case
 * where the API has its own event — carrying the same `request_id` — so the two
 * sides of the incident line up.
 */
export function reportRequestFailure(error: unknown, route?: string): void {
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status !== 'number' || status < SERVER_FAULT_FLOOR) return;

  const requestId = (error as { requestId?: unknown }).requestId;

  captureException(error, {
    status,
    ...(route === undefined ? {} : { route }),
    ...(typeof requestId === 'string' ? { requestId } : {}),
  });
}
