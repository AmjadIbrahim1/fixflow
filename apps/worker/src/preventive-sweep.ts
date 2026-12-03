import type { LogFn } from './logger.js';
import type { PreventiveScanReport } from '@fixflow/db';

/**
 * The preventive sweep (P10-T5).
 *
 * A thin wrapper for one reason: the scan happens on a timer nobody watches, so
 * the only thing worth testing here is *when it speaks*. A pass that generated
 * nothing is the common case and must be silent — a line every five minutes saying
 * "0 generated" is how the log that also carries an outage becomes unreadable.
 *
 * The work itself is `runPreventiveScan` in `@fixflow/db`, which the API tests
 * exercise with a fixed clock. This file owns the schedule and the vocabulary.
 */
export interface PreventiveSweepOptions {
  scan: () => Promise<PreventiveScanReport>;
  log?: LogFn;
}

export async function runPreventiveSweep(
  options: PreventiveSweepOptions,
): Promise<PreventiveScanReport> {
  const report = await options.scan();

  if (report.generated > 0 || report.blocked > 0 || report.resumed > 0) {
    options.log?.('preventive sweep', {
      tenants: report.tenants,
      due: report.due,
      generated: report.generated,
      blocked: report.blocked,
      resumed: report.resumed,
    });
  }

  return report;
}
