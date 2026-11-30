import { reminderBucketKey } from '@fixflow/shared';

import type { LogFn } from './logger.js';
import type { ReminderTarget } from '@fixflow/db';

/**
 * The discovery half of the reminder sweep (P8-T6).
 *
 * Two rules, both learned from the SLA scan:
 *
 *  - **The queue job id is deterministic**, so a sweep that runs every five
 *    minutes does not queue five identical jobs: the second `add` with the same
 *    id is refused by BullMQ. The day bucket means the target is reconsidered
 *    tomorrow, which is exactly how often a reminder should repeat.
 *  - **Discovery writes nothing.** It names targets; the processor re-reads and
 *    decides. A sweep that acted directly would be a second implementation of the
 *    same rules, and the two would drift the first time a threshold changed.
 *
 * Zero is a valid sweep and the common one: most passes find nothing due.
 */
export interface ReminderSweepOptions {
  findTargets: (now: Date) => Promise<ReminderTarget[]>;
  /** Adds one job. Implemented by the queue in the worker and by a fake in tests. */
  enqueue: (target: ReminderTarget, jobId: string) => Promise<void>;
  now?: () => Date;
  log?: LogFn;
}

export interface ReminderSweepResult {
  targets: number;
  queued: number;
}

/**
 * The job-id bucket for a reminder: the hour, so the second stage can be reached
 * the same day (the claim is permanent; see `reminderBucketKey` in `shared`).
 */
export function reminderJobId(target: ReminderTarget, now: Date): string {
  const id = target.kind === 'work_order' ? target.workOrderId : target.requestId;
  return `remind-${target.kind === 'work_order' ? 'wo' : 'req'}-${id ?? 'unknown'}-${reminderBucketKey(now)}`;
}

export async function runReminderSweep(
  options: ReminderSweepOptions,
): Promise<ReminderSweepResult> {
  const now = options.now?.() ?? new Date();
  const targets = await options.findTargets(now);

  let queued = 0;
  for (const target of targets) {
    await options.enqueue(target, reminderJobId(target, now));
    queued += 1;
  }

  if (queued > 0) {
    options.log?.('reminder sweep found work', { targets: targets.length, queued });
  }

  return { targets: targets.length, queued };
}
