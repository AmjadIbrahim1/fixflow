import type { WebFailureContext } from '@/lib/sentry-env';

/**
 * The crash-reporting seam the app boots with (2026-12-06).
 *
 * `lib/sentry.ts` imports `@sentry/react` at module scope, and that module is
 * ~100 files of SDK — the single largest thing in the entry bundle, paid by every
 * visitor including the ones who load the landing page. The SDK is worth that on
 * a deployment with a DSN and worth nothing on one without, so the import moved
 * behind a check: `main.tsx` reads the build-time DSN, and only then loads the
 * reporter and registers it here.
 *
 * Everything else talks to this seam, which is always present and always safe:
 * before registration a crash goes to the console, exactly as it did when the
 * reporter was disabled.
 */
export type CrashReporter = {
  captureException: (error: unknown, context?: WebFailureContext) => void;
  close: () => Promise<void>;
};

let reporter: CrashReporter | null = null;

/** Registers the loaded reporter. Called once, from `main.tsx`. */
export function setCrashReporter(next: CrashReporter | null): void {
  reporter = next;
}

/**
 * Reports a crash, if a reporter is registered.
 *
 * A crash that happens before the reporter finishes loading is logged rather than
 * dropped silently: the console is where an unsent report is already visible, and
 * an event that never leaves the page cannot be recovered asynchronously.
 */
export function captureCrash(error: unknown, context?: WebFailureContext): void {
  if (reporter !== null) {
    reporter.captureException(error, context);
    return;
  }

  console.error('[telemetry] crash before the reporter loaded', error);
}

/** Flushes buffered events on `pagehide`. A no-op when nothing is registered. */
export function closeReporter(): Promise<void> {
  return reporter === null ? Promise.resolve() : reporter.close();
}
