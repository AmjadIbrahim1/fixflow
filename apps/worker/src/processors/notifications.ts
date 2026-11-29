import { emailEnabledTypes, markNotificationsMailed, pendingNotifications } from '@fixflow/db';

import { defineProcessor } from '../processor.js';

import type { LogFn } from '../logger.js';
import type { PendingNotification, Transaction } from '@fixflow/db';
import type { Locale } from '@fixflow/shared';

/**
 * The batched notification email (P8-T3, edge Q76).
 *
 * In-app rows are written by the mutation that caused them, immediately. This
 * processor deals only with the **email** half, and only after the producer's
 * window has elapsed: it asks "what is still unsent for this request?", groups it
 * by recipient, and sends one message each.
 *
 * Three properties are why it is shaped this way:
 *
 *  1. **One message per recipient, not per event.** Five status changes inside the
 *     window are five rows and one email.
 *  2. **Preferences are applied per type at send time.** A person who turned email
 *     off for comments still receives the SLA alert batched with them; a person who
 *     turned off every type in the batch is marked handled without a message —
 *     otherwise the rows would be retried forever for an email nobody wants.
 *  3. **Nothing is stamped before it is delivered.** `markMailed` runs only after
 *     `deliver` resolves, so a failed send leaves the rows pending for the retry,
 *     and the delivery's job id is derived from this job's id so the retry cannot
 *     send twice.
 */
export interface DigestStore {
  pending(tenantId: string, requestId: string): Promise<PendingNotification[]>;
  emailEnabledFor(userId: string, types: readonly string[]): Promise<Set<string>>;
  markMailed(tenantId: string, ids: readonly string[]): Promise<void>;
}

export interface DigestMessage {
  tenantId: string;
  to: string;
  locale: Locale;
  requestId: string;
  /** The request's human code, so the email names what it is about. */
  requestCode: string | null;
  /** Deterministic per (job, recipient): a retried job is not a second email. */
  jobId: string;
  count: number;
  types: string[];
}

export interface NotificationDigestOptions {
  /** Hands one message to the email queue. Rejecting means "not delivered". */
  deliver: (message: DigestMessage) => Promise<void>;
  /** Defaults to the real tables, read inside the job's transaction. */
  store?: (tx: Transaction) => DigestStore;
  log?: LogFn;
}

/** The production store: the job's transaction, never the pool. */
const databaseStore = (tx: Transaction): DigestStore => ({
  pending: (tenantId, requestId) => pendingNotifications(tx, tenantId, requestId),
  emailEnabledFor: (userId, types) => emailEnabledTypes(tx, userId, types),
  markMailed: (tenantId, ids) => markNotificationsMailed(tx, tenantId, ids),
});

export function createNotificationDigestProcessor(options: NotificationDigestOptions) {
  const store = options.store ?? databaseStore;
  const log = options.log ?? (() => undefined);

  return defineProcessor({
    queue: 'notifications',
    name: 'digest',
    async handle({ payload, tx, jobId }) {
      const reader = store(tx);
      const pending = await reader.pending(payload.tenantId, payload.requestId);

      if (pending.length === 0) {
        log('notification digest had nothing pending', {
          tenantId: payload.tenantId,
          requestId: payload.requestId,
        });
        return;
      }

      // One digest per recipient. A batch across several people is several emails;
      // a batch for one person is never more than one.
      const byUser = new Map<string, PendingNotification[]>();
      for (const row of pending) {
        const group = byUser.get(row.userId) ?? [];
        group.push(row);
        byUser.set(row.userId, group);
      }

      for (const [userId, group] of byUser) {
        const types = [...new Set(group.map((row) => row.type))];
        const wantsEmail = await reader.emailEnabledFor(userId, types);
        const rowsToSend = group.filter((row) => wantsEmail.has(row.type));

        if (rowsToSend.length > 0) {
          const first = rowsToSend[0];
          if (first === undefined) continue;

          if (first.emailInvalid) {
            // A known-bad address is not retried; the rows are still stamped so the
            // batch does not loop on it forever (edge Q72).
            log('notification digest skipped: address marked invalid', {
              tenantId: payload.tenantId,
              userId,
            });
          } else {
            await options.deliver({
              tenantId: payload.tenantId,
              to: first.email,
              locale: first.locale,
              requestId: payload.requestId,
              requestCode: first.requestCode,
              count: rowsToSend.length,
              types: [...new Set(rowsToSend.map((row) => row.type))],
              jobId: `${jobId}-${first.memberId}`,
            });
          }
        }

        await reader.markMailed(
          payload.tenantId,
          group.map((row) => row.id),
        );
      }

      log('notification digest handled', {
        tenantId: payload.tenantId,
        requestId: payload.requestId,
        recipients: byUser.size,
      });
    },
  });
}
