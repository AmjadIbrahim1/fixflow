/**
 * A periodic pass with an overlap guard (P8-T6).
 *
 * The SLA scan has its own loop because it has a report worth logging; this is the
 * same shape for passes whose result is already logged by the thing they call.
 * Keeping the guard in one place is the point: two overlapping sweeps would read
 * the same targets and race for the same job ids, which is survivable but wastes a
 * whole pass — and on a busy tenant that is the pass that matters.
 */
export interface PeriodicLoopOptions {
  intervalMs: number;
  run: () => Promise<void>;
  log: (message: string, detail?: Record<string, unknown>) => void;
  onError: (error: unknown) => void;
  /** Timer injection: the tests drive ticks by hand instead of waiting. */
  setInterval?: (handler: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export interface PeriodicLoop {
  /** Runs one pass if none is in flight. Returns whether it ran. */
  tick: () => Promise<boolean>;
  stop: () => void;
  isRunning: () => boolean;
}

export function startPeriodicLoop(options: PeriodicLoopOptions): PeriodicLoop {
  const setIntervalFn =
    options.setInterval ??
    ((handler: () => void, ms: number) => globalThis.setInterval(handler, ms));
  const clearIntervalFn =
    options.clearInterval ??
    ((handle: unknown) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>));

  let running = false;

  async function tick(): Promise<boolean> {
    if (running) {
      options.log('periodic pass still running, skipping this tick');
      return false;
    }
    running = true;

    try {
      await options.run();
      return true;
    } catch (error) {
      // A failed pass must not kill the loop: the next tick is the retry, and the
      // database is the record of what already happened.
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
