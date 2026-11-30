import { notifications } from '@fixflow/db';
import { notificationDedupeKey, type NotificationType } from '@fixflow/shared';

import type { JobQueue } from '../../lib/queue.js';
import type { Transaction } from '@fixflow/db';

/**
 * Writing notifications, and scheduling the batched email (P8-T3).
 *
 * Two halves with different timing, which is the whole of edge Q76:
 *
 *  - `notify` runs **inside the mutation's transaction**. A rolled-back request
 *    must not leave a notification pointing at a request that was never saved, so
 *    it takes the caller's `tx` and has no fallback.
 *  - `schedule` runs **after the commit**. It enqueues one delayed job per
 *    (tenant, request) per window, so a burst of five status changes produces five
 *    in-app rows immediately and one email later.
 *
 * The insert is `on conflict do nothing` on `(tenant, recipient, dedupe_key)`: a
 * retried mutation is a no-op rather than a second row, and "no row returned" is
 * how the caller knows nothing new happened — which is also what stops the batcher
 * from being scheduled for an event that was already delivered.
 */
export interface NotifyInput {
  tenantId: string;
  /** The membership that should see this, resolved by the caller from the tenant's data. */
  recipientMemberId: string;
  type: NotificationType;
  /** The request it is about; the batcher and the link both use it. */
  requestId: string;
  /** Ids and short values only: never a URL, never a comment body (Q78). */
  payload: Record<string, string>;
  /** The row the message is about. */
  entityId: string;
  /** Distinguishes repeated events for the same row. */
  version: string | number;
}

/**
 * What a created notification is worth to the code that has to announce it.
 *
 * The id is needed because the realtime event tells the recipient's bell *which*
 * row appeared, so it can mark it unread without refetching the page. Returning a
 * record rather than a bare id keeps the recipient (the membership, not the user)
 * travelling with the row it belongs to, so the publisher cannot announce an id to
 * the wrong inbox.
 */
export interface NotificationRef {
  id: string;
  recipientMemberId: string;
  type: NotificationType;
  requestId: string;
}

/**
 * Inserts one notification, returning its id only when it is new.
 *
 * `null` means the same event was already recorded for this recipient — a retry,
 * or a producer called twice — and the caller must not schedule another email or
 * publish a second realtime event for a row that already existed.
 */
export async function notify(tx: Transaction, input: NotifyInput): Promise<NotificationRef | null> {
  const [inserted] = await tx
    .insert(notifications)
    .values({
      tenantId: input.tenantId,
      recipientMemberId: input.recipientMemberId,
      type: input.type,
      requestId: input.requestId,
      payload: input.payload,
      dedupeKey: notificationDedupeKey({
        type: input.type,
        entityId: input.entityId,
        version: input.version,
      }),
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });

  if (inserted === undefined) return null;

  return {
    id: inserted.id,
    recipientMemberId: input.recipientMemberId,
    type: input.type,
    requestId: input.requestId,
  };
}

/** How long the email side waits, so a burst becomes one message (edge Q76). */
export const DEFAULT_BATCH_WINDOW_MS = 5 * 60_000;

export interface NotificationScheduler {
  /** Queues the digest for one request; safe to call more than once. */
  schedule(tenantId: string, requestId: string): Promise<void>;
}

export interface NotificationSchedulerOptions {
  queue: JobQueue;
  /** Overridable in tests; production uses the five-minute window. */
  windowMs?: number;
  /** Sandbox mode accepts the call and enqueues nothing (edge Q100). */
  disabled?: boolean;
  now?: () => Date;
}

/**
 * The email batcher.
 *
 * The job id is `notify-<tenant>-<request>-<bucket>` where the bucket is the
 * window index: every event inside one window maps to the same id, so BullMQ keeps
 * one job and a retry is a duplicate rather than a second send. Colons are not
 * used because BullMQ rejects them in custom ids — the dead-letter sink shipped
 * that bug once already.
 */
export function createNotificationScheduler(
  options: NotificationSchedulerOptions,
): NotificationScheduler {
  const windowMs = options.windowMs ?? DEFAULT_BATCH_WINDOW_MS;
  const now = options.now ?? (() => new Date());
  const disabled = options.disabled ?? false;

  return {
    async schedule(tenantId, requestId) {
      if (disabled) return;

      const at = now().getTime();
      const bucket = Math.floor(at / windowMs);

      await options.queue.enqueue(
        'notifications',
        { tenantId, requestId },
        {
          jobId: `notify-${tenantId}-${requestId}-${bucket}`,
          // Fire after the window closes, so every event that arrives meanwhile is
          // in the same message.
          delayMs: windowMs,
        },
      );
    },
  };
}
