/**
 * The notification vocabulary (P8-T3).
 *
 * One list, in `shared`, because four different places have to agree on it: the
 * table's CHECK constraint, the service that writes rows, the worker that batches
 * them into an email, and the preferences screen that lets somebody opt out. A
 * type that exists in three of those and not the fourth is either a row nobody can
 * unsubscribe from or a preference that never matches anything.
 *
 * `entityId` in `notificationDedupeKey` is the thing the message is *about* — a
 * request id, a work-order id — and `version` distinguishes repeated events for
 * that thing. The pair is what makes a retried mutation produce one row.
 */

/** Every event a person can be notified about today. */
export const NOTIFICATION_TYPES = [
  'request_created',
  'request_status_changed',
  'request_comment',
  'work_order_assigned',
  'work_order_status_changed',
  /**
   * A nudge that a job is waiting on somebody (P8-T6): the technician has not
   * acknowledged the assignment, the order has gone stale, or a dispatcher is
   * being told the nudge was ignored. One type rather than three because the
   * recipient, the channel, and the opt-out are identical; the sentence in the
   * interface is chosen from `payload.stage`.
   */
  'work_order_reminder',
  /**
   * "Was it actually fixed?" — the resident's follow-up on a resolved request
   * (edge Q46). Separate from `request_status_changed` because it asks for an
   * action rather than reporting one.
   */
  'request_resolution_reminder',
  'sla_breached',
  /**
   * A preventive schedule came due while its previous job was still open
   * (edge Q87). Sent to the dispatchers, once per cycle, instead of creating a
   * second work order or silently skipping the schedule.
   */
  'preventive_blocked',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** The delivery channels edge Q76 distinguishes: in-app now, email later. */
export const NOTIFICATION_CHANNELS = ['in_app', 'email'] as const;

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/**
 * Whether a value is a notification type.
 *
 * Used by the preferences endpoint to reject an unknown event with a field error
 * instead of storing a row that no producer will ever look up.
 */
export function isNotificationType(value: string): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

/** Whether a value is a delivery channel. */
export function isNotificationChannel(value: string): value is NotificationChannel {
  return (NOTIFICATION_CHANNELS as readonly string[]).includes(value);
}

/**
 * The idempotency key of one notification.
 *
 * `(type, entityId, version)` is the identity the unique index enforces: the same
 * status change applied twice (a retried request) produces the same key, so the
 * second insert is a no-op rather than a second row and a second email.
 *
 * The parts are slugged to `[A-Za-z0-9_-]` so the key stays bounded — the column
 * has a length CHECK, and an entity id from a caller must not be able to overflow
 * it.
 */
export function notificationDedupeKey(input: {
  type: NotificationType;
  entityId: string;
  version: string | number;
}): string {
  const slug = (value: string): string =>
    value
      .trim()
      .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
      .replaceAll(/^-+|-+$/g, '')
      .slice(0, 64);

  const type = slug(input.type);
  const entityId = slug(input.entityId);
  const version = slug(String(input.version));

  if (entityId === '' || version === '') {
    throw new Error('notificationDedupeKey requires an entity id and a version');
  }

  return `${type}:${entityId}:${version}`;
}
