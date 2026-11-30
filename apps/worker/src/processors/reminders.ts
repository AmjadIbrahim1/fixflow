import {
  applyResolutionFollowUp,
  applyWorkOrderReminder,
  type ReminderNotification,
  type ResolutionOutcome,
  type Transaction,
} from '@fixflow/db';

import { defineProcessor, type WorkerProcessor } from '../processor.js';

import type { LogFn } from '../logger.js';

/**
 * The reminder processor (P8-T6).
 *
 * The job carries ids, never a decision: the sweep decided *who to look at*, and
 * this handler re-reads the row and applies the rule against a fresh clock. A
 * technician who acknowledged the work between the sweep and the job therefore
 * gets nothing, which is the correct outcome and impossible if the verdict
 * travelled in the payload.
 *
 * The store is a seam, not an abstraction for its own sake: the rules live in
 * `@fixflow/shared` and the SQL lives in `@fixflow/db`, so these tests drive the
 * real handler with a recording store and a clock they own — no database, no
 * sleep, and no second copy of the decision.
 */
export interface ReminderStore {
  applyWorkOrderReminder: (
    tx: Transaction,
    tenantId: string,
    workOrderId: string,
    now: Date,
  ) => Promise<ReminderNotification[]>;
  applyResolutionFollowUp: (
    tx: Transaction,
    tenantId: string,
    requestId: string,
    now: Date,
  ) => Promise<ResolutionOutcome>;
}

export interface ReminderProcessorOptions {
  /** Defaults to the database implementation. */
  store?: ReminderStore;
  /** Injected so a test can move the clock; production reads the wall clock. */
  now?: () => Date;
  log?: LogFn;
  /** Called per created row, so the worker can publish the realtime hint. */
  onNotification?: (notification: ReminderNotification) => void;
}

export function createReminderProcessor(options: ReminderProcessorOptions = {}): WorkerProcessor {
  const store: ReminderStore = options.store ?? {
    applyWorkOrderReminder,
    applyResolutionFollowUp,
  };
  const now = options.now ?? (() => new Date());

  return defineProcessor({
    queue: 'reminders',
    name: 'reminders',
    async handle({ payload, tx, jobId }) {
      const at = now();

      if (payload.workOrderId !== undefined) {
        const created = await store.applyWorkOrderReminder(
          tx,
          payload.tenantId,
          payload.workOrderId,
          at,
        );

        for (const notification of created) options.onNotification?.(notification);
        options.log?.('work order reminder evaluated', {
          jobId,
          workOrderId: payload.workOrderId,
          created: created.length,
        });
        return;
      }

      // The contract guarantees one of the two ids is present; the check is still
      // written because the type is optional, and a job that names neither must be
      // an explicit no-op rather than a crash in the worker loop.
      if (payload.requestId === undefined) {
        options.log?.('reminder job named no target', { jobId });
        return;
      }

      const outcome = await store.applyResolutionFollowUp(
        tx,
        payload.tenantId,
        payload.requestId,
        at,
      );

      if (outcome.reminder !== null) options.onNotification?.(outcome.reminder);
      if (outcome.closed !== null) options.onNotification?.(outcome.closed);

      options.log?.('resolution follow-up evaluated', {
        jobId,
        requestId: payload.requestId,
        reminded: outcome.reminder !== null,
        closed: outcome.closed !== null,
      });
    },
  });
}
