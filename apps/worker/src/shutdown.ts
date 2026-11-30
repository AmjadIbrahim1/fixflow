import type { LogFn } from './logger.js';

/**
 * Graceful shutdown (P8-T1).
 *
 * A worker that exits on SIGTERM while holding a job loses it in the worst
 * possible way: the claim committed in Postgres, the acknowledgement never
 * reached Redis, and so the job is redelivered to a claim that now says "already
 * done" and is skipped. The work may or may not have finished depending on where
 * the signal landed — a half-sent email is the outcome nobody can debug.
 *
 * The fix is ordering, not patience: **pause first**, which stops the worker from
 * taking new jobs while leaving in-flight ones alone, and only then close, which
 * waits for them. Closing without pausing lets the worker pick up one more job
 * while it is already shutting down, which is the same race in a smaller window.
 *
 * A timeout exists because "waits for in-flight jobs" is a promise about a
 * well-behaved job, and a job stuck on a socket that never times out is not. Past
 * the deadline the workers are force-closed and the shutdown is reported as
 * timed out, which is a page, not a silent hang — an orchestrator that has to
 * SIGKILL will take the whole process down mid-write instead.
 */

/** The slice of a BullMQ `Worker` that draining needs. */
export interface DrainableWorker {
  /** Stops taking new jobs; in-flight ones continue. */
  pause: () => Promise<void>;
  /** Waits for in-flight jobs, then disconnects. `force` abandons them. */
  close: (force?: boolean) => Promise<void>;
  /** Queue name, for logs. */
  name?: string;
}

export interface DrainOptions {
  /** How long to wait for in-flight jobs before forcing. */
  timeoutMs: number;
  log: LogFn;
}

export interface DrainResult {
  /** Workers that closed cleanly. */
  drained: number;
  /** True when the deadline was hit and `close(true)` was used. */
  timedOut: boolean;
}

export async function drainWorkers(
  workers: readonly DrainableWorker[],
  options: DrainOptions,
): Promise<DrainResult> {
  if (workers.length === 0) {
    return { drained: 0, timedOut: false };
  }

  // The deadline starts **before** `pause()`. A paused worker on a dead Redis can
  // retry forever (the clients deliberately use `maxRetriesPerRequest: null`), so
  // starting the timer after pausing means the timer never starts at all.
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout');
    }, options.timeoutMs);
    // Do not keep the process alive just to fire this.
    timer.unref?.();
  });

  const forceClose = async (): Promise<void> => {
    await Promise.all(
      workers.map(async (worker) => {
        try {
          await worker.close(true);
        } catch {
          // Already on the way out.
        }
      }),
    );
  };

  try {
    // 1. Stop intake. A failure to pause is not fatal — closing still waits for
    //    in-flight work — but it does mean one more job may be picked up.
    const paused = Promise.all(
      workers.map(async (worker) => {
        try {
          await worker.pause();
        } catch (error) {
          options.log('failed to pause worker during shutdown', {
            queue: worker.name ?? 'unknown',
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    ).then(() => 'paused' as const);

    if ((await Promise.race([paused, deadline])) === 'timeout') {
      options.log('shutdown deadline reached while pausing; forcing workers closed', {
        timeoutMs: options.timeoutMs,
        count: workers.length,
      });
      await forceClose();
      return { drained: 0, timedOut: true };
    }

    options.log('workers paused; waiting for in-flight jobs', { count: workers.length });

    // 2. Close, which resolves once in-flight jobs have settled.
    const closing = Promise.all(workers.map((worker) => worker.close())).then(
      () => 'closed' as const,
    );

    if ((await Promise.race([closing, deadline])) === 'timeout') {
      options.log('shutdown deadline reached; forcing workers closed', {
        timeoutMs: options.timeoutMs,
        count: workers.length,
      });
      await forceClose();
      return { drained: 0, timedOut: true };
    }

    return { drained: workers.length, timedOut: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
