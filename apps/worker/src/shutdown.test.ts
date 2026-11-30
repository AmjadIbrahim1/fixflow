import { describe, expect, it, vi } from 'vitest';

import { drainWorkers, type DrainableWorker } from './shutdown.js';

/**
 * P8-T1 behaviour: SIGTERM drains in-flight jobs instead of abandoning them.
 *
 * The fake worker below is the worker's actual contract, not an approximation of
 * it: `pause` stops intake instantly, `close` resolves when the last in-flight job
 * settles. That is exactly what BullMQ's `Worker` does, and it is the reason a
 * shutdown that pauses before closing is safe while one that only closes is not.
 */
function inFlightWorker(options: { settleAfterMs: number; name: string }): {
  worker: DrainableWorker;
  paused: boolean;
  finished: boolean;
  closed: boolean;
} {
  const state = { paused: false, finished: false, closed: false };

  const worker: DrainableWorker = {
    name: options.name,
    pause: () => {
      state.paused = true;
      return Promise.resolve();
    },
    close: async () => {
      // Only a pause means no *new* job will be picked up; the running one still
      // has to be given time to land.
      await new Promise((resolve) => setTimeout(resolve, options.settleAfterMs));
      state.finished = true;
      state.closed = true;
    },
  };

  return {
    worker,
    get paused() {
      return state.paused;
    },
    get finished() {
      return state.finished;
    },
    get closed() {
      return state.closed;
    },
  };
}

describe('drainWorkers', () => {
  it('waits for in-flight jobs before resolving', async () => {
    const heavy = inFlightWorker({ settleAfterMs: 120, name: 'email' });
    const log = vi.fn();

    const result = await drainWorkers([heavy.worker], { timeoutMs: 5_000, log });

    expect(result).toEqual({ drained: 1, timedOut: false });
    expect(heavy.paused).toBe(true);
    expect(heavy.finished).toBe(true);
    expect(heavy.closed).toBe(true);
  });

  it('pauses before closing so no new job is picked up mid-shutdown', async () => {
    const order: string[] = [];
    const worker: DrainableWorker = {
      name: 'sla',
      pause: () => {
        order.push('pause');
        return Promise.resolve();
      },
      close: () => {
        order.push('close');
        return Promise.resolve();
      },
    };

    await drainWorkers([worker], { timeoutMs: 1_000, log: vi.fn() });

    expect(order).toEqual(['pause', 'close']);
  });

  it('forces the close and reports a timeout when a job refuses to settle', async () => {
    const closeCalls: (boolean | undefined)[] = [];
    let paused = false;

    const stuck: DrainableWorker = {
      name: 'exports',
      pause: () => {
        paused = true;
        return Promise.resolve();
      },
      // Never settles unless forced: a socket that never times out.
      close: (force?: boolean) => {
        closeCalls.push(force);
        return force === true ? Promise.resolve() : new Promise<void>(() => undefined);
      },
    };

    const result = await drainWorkers([stuck], { timeoutMs: 50, log: vi.fn() });

    expect(paused).toBe(true);
    expect(result).toEqual({ drained: 0, timedOut: true });
    // Closed patiently first, then forcibly — never abandoned without a close.
    expect(closeCalls).toEqual([undefined, true]);
  });

  it('starts the deadline before pause, so a hung pause cannot hang shutdown', async () => {
    const closeCalls: (boolean | undefined)[] = [];
    const stuck: DrainableWorker = {
      name: 'email',
      // A Redis client with no request timeout can retry forever.
      pause: () => new Promise<void>(() => undefined),
      close: (force?: boolean) => {
        closeCalls.push(force);
        return Promise.resolve();
      },
    };

    const result = await drainWorkers([stuck], { timeoutMs: 20, log: vi.fn() });

    expect(result).toEqual({ drained: 0, timedOut: true });
    expect(closeCalls).toEqual([true]);
  });

  it('treats an empty worker list as already drained', async () => {
    const result = await drainWorkers([], { timeoutMs: 1_000, log: vi.fn() });
    expect(result).toEqual({ drained: 0, timedOut: false });
  });
});
