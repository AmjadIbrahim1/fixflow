import { describe, expect, it, vi } from 'vitest';

import { startScanLoop, type ScanLoopOptions } from './scan-loop.js';

/**
 * The scan loop's scheduling behaviour (P7-T4).
 *
 * The scan itself is covered against a real database in the API suite; this file is
 * about the things a timer gets wrong: overlapping ticks, a failed pass killing the
 * loop, and a log line every sixty seconds that nobody reads.
 */
interface ScanResult {
  tenants: number;
  breached: number;
  escalated: number;
  catchUpDelayMs: number;
}

function makeLoop(overrides: Partial<ScanLoopOptions> = {}) {
  const log = vi.fn();
  const onError = vi.fn();

  // Timers are never started here: the tests tick by hand, so nothing waits.
  const options: ScanLoopOptions = {
    runScan: async () => ({ tenants: 1, breached: 0, escalated: 0, catchUpDelayMs: 0 }),
    intervalMs: 60_000,
    setInterval: () => 1,
    clearInterval: () => undefined,
    log,
    onError,
    ...overrides,
  };

  return { loop: startScanLoop(options), log, onError };
}

describe('startScanLoop', () => {
  it('runs a pass and reports what it found', async () => {
    const runScan = vi.fn(async () => ({
      tenants: 2,
      breached: 3,
      escalated: 4,
      catchUpDelayMs: 0,
    }));

    const { loop, log } = makeLoop({ runScan });

    await expect(loop.tick()).resolves.toBe(true);
    expect(runScan).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      'sla scan pass',
      expect.objectContaining({ tenants: 2, breached: 3, escalated: 4 }),
    );
  });

  it('stays quiet when a pass found nothing worth reporting', async () => {
    const { loop, log } = makeLoop();

    await loop.tick();

    // A line every minute saying "nothing due" is how a log becomes unread.
    expect(log).not.toHaveBeenCalled();
  });

  it('logs a pass that caught up on a backlog, even with no breach', async () => {
    const { loop, log } = makeLoop({
      runScan: async () => ({ tenants: 1, breached: 0, escalated: 0, catchUpDelayMs: 120_000 }),
    });

    await loop.tick();

    expect(log).toHaveBeenCalledWith(
      'sla scan pass',
      expect.objectContaining({ catchUpSeconds: 120 }),
    );
  });

  it('does not start a second pass while one is in flight', async () => {
    // A deferred the test controls: the first pass parks inside it, which is the
    // only way to observe "a pass is still running" without a race.
    let resolveFirst: ((value: ScanResult) => void) | undefined;
    const firstPass = new Promise<ScanResult>((resolve) => {
      resolveFirst = resolve;
    });

    let calls = 0;
    const runScan = vi.fn(() => {
      calls += 1;
      if (calls === 1) return firstPass;
      return Promise.resolve<ScanResult>({
        tenants: 1,
        breached: 0,
        escalated: 0,
        catchUpDelayMs: 0,
      });
    });

    const { loop, log } = makeLoop({ runScan });

    const first = loop.tick();
    // The second call arrives while the first is still awaiting the database.
    await expect(loop.tick()).resolves.toBe(false);
    expect(runScan).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('sla scan still running, skipping this tick');

    resolveFirst?.({ tenants: 1, breached: 1, escalated: 1, catchUpDelayMs: 0 });
    await expect(first).resolves.toBe(true);

    // Once it finished, the guard is clear.
    await expect(loop.tick()).resolves.toBe(true);
    expect(runScan).toHaveBeenCalledTimes(2);
  });

  it('survives a failed pass and reports it', async () => {
    const error = new Error('database went away');
    const { loop, onError } = makeLoop({
      runScan: async () => {
        throw error;
      },
    });

    await expect(loop.tick()).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith(error);

    // The next tick is the retry; the loop did not die.
    expect(loop.isRunning()).toBe(false);
  });

  it('reports whether a pass is in flight', async () => {
    let release: (() => void) | undefined;
    const { loop } = makeLoop({
      runScan: () =>
        new Promise((resolve) => {
          release = () => {
            resolve({ tenants: 0, breached: 0, escalated: 0, catchUpDelayMs: 0 });
          };
        }),
    });

    expect(loop.isRunning()).toBe(false);
    const pending = loop.tick();
    expect(loop.isRunning()).toBe(true);

    release?.();
    await pending;
    expect(loop.isRunning()).toBe(false);
  });
});
