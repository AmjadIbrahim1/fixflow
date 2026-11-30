import { membersWithPermission, notifyMembers, workOrderAssigneeMemberIds } from '@fixflow/db';
import {
  NOTIFICATION_DIGEST_WINDOW_MS,
  notificationDigestJobId,
  type NotificationType,
} from '@fixflow/shared';

import type { JobQueue } from '../../lib/queue.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type { Transaction, CreatedNotification } from '@fixflow/db';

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
export type NotificationRef = CreatedNotification;

/**
 * Inserts one notification, returning its id only when it is new.
 *
 * `null` means the same event was already recorded for this recipient — a retry,
 * or a producer called twice — and the caller must not schedule another email or
 * publish a second realtime event for a row that already existed.
 */
export async function notify(tx: Transaction, input: NotifyInput): Promise<NotificationRef | null> {
  const [created] = await notifyMembers(tx, {
    tenantId: input.tenantId,
    recipientMemberIds: [input.recipientMemberId],
    type: input.type,
    requestId: input.requestId,
    payload: input.payload,
    entityId: input.entityId,
    version: input.version,
  });

  return created ?? null;
}

/**
 * How long the email side waits, so a burst becomes one message (edge Q76).
 *
 * The value lives in `@fixflow/shared` since P8-T6: the worker schedules the same
 * digest after an SLA escalation, and two processes deriving the id from two
 * copies of this number is how one window becomes two emails.
 */
export const DEFAULT_BATCH_WINDOW_MS = NOTIFICATION_DIGEST_WINDOW_MS;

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
 * The job id comes from `@fixflow/shared` so the worker's SLA producer and this
 * one agree: every event inside one window maps to the same id, and BullMQ keeps
 * one job. The id contains no colon — BullMQ rejects them in custom ids, a bug
 * the dead-letter sink shipped once already.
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

      await options.queue.enqueue(
        'notifications',
        { tenantId, requestId },
        {
          jobId: notificationDigestJobId({ tenantId, requestId, at: now(), windowMs }),
          // Fire after the window closes, so every event that arrives meanwhile is
          // in the same message.
          delayMs: windowMs,
        },
      );
    },
  };
}

/**
 * Tells the people who triage that a request exists.
 *
 * The recipients are the holders of `request.assign`, not the whole staff room:
 * the socket broadcast is ephemeral, while an inbox row is durable, and every
 * technician keeping a permanent record of every resident's leak is a notification
 * system people turn off. The actor is excluded — filing on somebody's behalf must
 * not notify the person who did it.
 */
export async function notifyRequestCreated(
  tx: Transaction,
  input: { tenantId: string; actorMemberId: string; requestId: string },
): Promise<CreatedNotification[]> {
  const dispatchers = await membersWithPermission(tx, input.tenantId, 'request.assign');

  return notifyMembers(tx, {
    tenantId: input.tenantId,
    recipientMemberIds: dispatchers,
    type: 'request_created',
    requestId: input.requestId,
    payload: { requestId: input.requestId },
    entityId: input.requestId,
    // A request is created exactly once, so `1` is its whole version history.
    version: 1,
    excludeMemberId: input.actorMemberId,
  });
}

export interface CommentNotificationInput {
  tenantId: string;
  actorMemberId: string;
  requesterMemberId: string;
  requestId: string;
  commentId: string;
  visibility: 'public' | 'internal';
  /** Whether the author counts as staff, by the one definition in `activity.ts`. */
  authorIsStaff: boolean;
}

/**
 * Who hears about a comment.
 *
 * Three cases, and each one is a different answer to "who is the other side?":
 *
 *  - **An internal note never reaches the requester** (edge Q78). It goes to the
 *    people working the request and the dispatchers, minus its author.
 *  - **Staff writing publicly** are answering the requester, so only the requester
 *    is told. Telling every colleague that a colleague replied is noise.
 *  - **A requester writing publicly** is asking for help: the dispatchers and the
 *    live assignees are told, because a comment nobody on the operations side sees
 *    is a request that silently waits.
 *
 * The payload carries ids and visibility, never the body: a notification is a
 * pointer, and the comment endpoint applies its own visibility filter.
 */
export async function notifyComment(
  tx: Transaction,
  input: CommentNotificationInput,
): Promise<CreatedNotification[]> {
  let recipients: string[];

  if (input.visibility === 'internal') {
    recipients = [
      ...(await membersWithPermission(tx, input.tenantId, 'request.assign')),
      ...(await workOrderAssigneeMemberIds(tx, input.tenantId, input.requestId)),
    ];
  } else if (input.authorIsStaff) {
    recipients = [input.requesterMemberId];
  } else {
    recipients = [
      ...(await membersWithPermission(tx, input.tenantId, 'request.assign')),
      ...(await workOrderAssigneeMemberIds(tx, input.tenantId, input.requestId)),
    ];
  }

  return notifyMembers(tx, {
    tenantId: input.tenantId,
    recipientMemberIds: recipients,
    type: 'request_comment',
    requestId: input.requestId,
    payload: {
      requestId: input.requestId,
      commentId: input.commentId,
      visibility: input.visibility,
    },
    entityId: input.requestId,
    // One comment is one event: a retried insert collides on the comment id.
    version: input.commentId,
    excludeMemberId: input.actorMemberId,
  });
}

/**
 * Tells the requester that their request moved.
 *
 * Used by a manual status change and by the status derived from work orders
 * (P6-T2), because both are the same fact to the person waiting: the request they
 * filed is now in a different state. An empty array means the requester is the
 * actor, or the same version was already announced.
 */
export async function notifyStatusChange(
  tx: Transaction,
  input: {
    tenantId: string;
    actorMemberId: string;
    requesterMemberId: string;
    requestId: string;
    status: string;
    version: number;
  },
): Promise<CreatedNotification[]> {
  return notifyMembers(tx, {
    tenantId: input.tenantId,
    recipientMemberIds: [input.requesterMemberId],
    type: 'request_status_changed',
    requestId: input.requestId,
    payload: { requestId: input.requestId, status: input.status },
    entityId: input.requestId,
    version: input.version,
    excludeMemberId: input.actorMemberId,
  });
}

export interface AnnounceNotificationsOptions {
  /** Rows the transaction committed. */
  created: readonly CreatedNotification[];
  tenantId: string;
  requestId: string;
  notifications?: NotificationScheduler | undefined;
  realtime?: RealtimeEmitter | undefined;
  onBackgroundError?: ((error: unknown, context: string) => void) | undefined;
}

/**
 * The post-commit tail every producer shares: schedule one digest, publish one
 * hint per row.
 *
 * Scheduling is best-effort by design. The transaction is already committed, so a
 * queue outage must be reported and swallowed: throwing would answer 500 for a
 * change that happened, and the retry would be refused as stale. The in-app row is
 * the durable half, and the bell will still fetch it.
 */
export async function announceNotifications(options: AnnounceNotificationsOptions): Promise<void> {
  if (options.created.length === 0) return;

  try {
    await options.notifications?.schedule(options.tenantId, options.requestId);
  } catch (error) {
    options.onBackgroundError?.(error, 'notification digest scheduling');
  }

  for (const notification of options.created) {
    options.realtime?.publish({
      type: 'notification.created',
      tenantId: notification.tenantId,
      recipientMemberId: notification.recipientMemberId,
      notificationId: notification.id,
      notificationType: notification.type,
    });
  }
}
