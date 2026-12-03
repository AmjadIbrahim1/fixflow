import { describe, expect, it, vi } from 'vitest';

import { runPreventiveSweep } from './preventive-sweep.js';

import type { PreventiveScanReport } from '@fixflow/db';

/**
 * The preventive sweep (P10-T5).
 *
 * Two behaviours, and the second one is the point: a pass that changed nothing
 * says nothing. The wrapper exists so the worker's log stays a record of events
 * rather than a heartbeat.
 */
function report(overrides: Partial<PreventiveScanReport> = {}): PreventiveScanReport {
  return { tenants: 2, resumed: 0, due: 0, generated: 0, blocked: 0, ...overrides };
}

describe('preventive sweep', () => {
  it('logs a pass that generated, blocked or resumed something', async () => {
    const log = vi.fn();

    const result = await runPreventiveSweep({
      scan: async () => report({ due: 3, generated: 2, blocked: 1 }),
      log,
    });

    expect(result.generated).toBe(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('preventive sweep', {
      tenants: 2,
      due: 3,
      generated: 2,
      blocked: 1,
      resumed: 0,
    });
  });

  it('stays silent when nothing happened', async () => {
    const log = vi.fn();

    await runPreventiveSweep({ scan: async () => report(), log });

    expect(log).not.toHaveBeenCalled();
  });

  it('reports a completion-resume pass even with nothing generated', async () => {
    const log = vi.fn();

    await runPreventiveSweep({ scan: async () => report({ resumed: 2 }), log });

    expect(log).toHaveBeenCalledWith('preventive sweep', expect.objectContaining({ resumed: 2 }));
  });

  it('lets a scan failure propagate so the loop logs it', async () => {
    await expect(
      runPreventiveSweep({
        scan: async () => {
          throw new Error('database is down');
        },
      }),
    ).rejects.toThrow('database is down');
  });
});
