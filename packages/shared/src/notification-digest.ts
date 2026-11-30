/**
 * The notification digest's window and job id (P8-T3, shared in P8-T6).
 *
 * The id has to be agreed by two producers that write notifications from
 * different processes: the API schedules a digest after a mutation, and the worker
 * schedules one after an SLA escalation. Both must map "this request, this
 * window" to the *same* job id, or a burst of five updates becomes five emails
 * with identical content — which is precisely the behaviour edge Q76 forbids.
 *
 * `bucket` is the window index, not a timestamp: every event inside one window
 * maps to one id, so BullMQ keeps one job and a retry is a duplicate rather than a
 * second send. Colons are avoided because BullMQ rejects them in custom ids.
 */
export const NOTIFICATION_DIGEST_WINDOW_MS = 5 * 60_000;

export interface NotificationDigestJobInput {
  tenantId: string;
  requestId: string;
  at: Date;
  /** Overridable so a test can pin the window; production uses five minutes. */
  windowMs?: number;
}

export function notificationDigestJobId(input: NotificationDigestJobInput): string {
  const windowMs = input.windowMs ?? NOTIFICATION_DIGEST_WINDOW_MS;
  const bucket = Math.floor(input.at.getTime() / windowMs);
  return `notify-${input.tenantId}-${input.requestId}-${bucket}`;
}
