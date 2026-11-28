/**
 * The worker's SLA scan (P7-T4).
 *
 * The API owns the scan logic; the worker owns the *schedule*. That split means the
 * same function the API exposes for a manual run is the one the timer calls, so a
 * catch-up after downtime and an ordinary tick cannot diverge.
 *
 * Two behaviours matter more than the timer itself:
 *
 *  - **The first tick runs at startup**, not sixty seconds later. A worker that was
 *    down for six hours has a backlog, and making it wait a minute to start clearing
 *    it is a minute of unnecessary overdue work.
 *  - **Ticks never overlap.** A slow pass must not be joined by the next one: two
 *    concurrent scans would be a race the dedupe would survive, but the second one
 *    would do all the reads for nothing. `running` is the guard.
 */
export interface ScanLoopOptions {
  /** One scan pass. Injected so the loop is testable without a database. */
  runScan: () => Promise<{
    tenants: number;
    breached: number;
    escalated: number;
    catchUpDelayMs: number;
  }>;
  intervalMs: number;
  /** Timer injection: the tests drive ticks by hand instead of waiting. */
  setInterval?: (handler: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  log: (message: string, detail?: Record<string, unknown>) => void;
  onError: (error: unknown) => void;
}

export interface ScanLoop {
  /** Runs one pass if none is in flight. Returns whether it ran. */
  tick: () => Promise<boolean>;
  stop: () => void;
  /** True while a pass is in flight, so a test can prove the overlap guard works. */
  isRunning: () => boolean;
}

export function startScanLoop(options: ScanLoopOptions): ScanLoop {
  const setIntervalFn =
    options.setInterval ??
    ((handler: () => void, ms: number) => globalThis.setInterval(handler, ms));
  const clearIntervalFn =
    options.clearInterval ??
    ((handle: unknown) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>));

  let running = false;

  async function tick(): Promise<boolean> {
    if (running) {
      options.log('sla scan still running, skipping this tick');
      return false;
    }
    running = true;

    try {
      const report = await options.runScan();
      // Only log a pass that did something: a line every minute saying "nothing due"
      // is how a useful log becomes one nobody reads.
      if (report.breached > 0 || report.escalated > 0 || report.catchUpDelayMs > 60_000) {
        options.log('sla scan pass', {
          tenants: report.tenants,
          breached: report.breached,
          escalated: report.escalated,
          catchUpSeconds: Math.round(report.catchUpDelayMs / 1000),
        });
      }
      return true;
    } catch (error) {
      // A failed pass must not kill the loop: the next tick is the retry, and the
      // database is the record of what has already been escalated.
      options.onError(error);
      return false;
    } finally {
      running = false;
    }
  }

  const handle = setIntervalFn(() => {
    void tick();
  }, options.intervalMs);

  return {
    tick,
    stop: () => clearIntervalFn(handle),
    isRunning: () => running,
  };
}
