import { and, eq, inArray, isNull } from 'drizzle-orm';

import { organizationMembers } from './schema/memberships.js';
import { notificationPreferences, notifications } from './schema/notifications.js';
import { maintenanceRequests } from './schema/requests.js';
import { users } from './schema/users.js';

import type { Transaction } from './tenant.js';
import type { Locale } from '@fixflow/shared';

/**
 * Notification reads and writes that belong to the database layer (P8-T3).
 *
 * They live here rather than in the worker or the API for the same reason the SLA
 * scan does: two processes need them and must not each keep a copy of the query.
 * The worker's digest processor reads through these; the API does not need them
 * (it writes notifications from inside a mutation's transaction, in
 * `modules/notifications/producer.ts`, and reads its own inbox in the service).
 */

/** One unsent notification, with the recipient it should be emailed to. */
export interface PendingNotification {
  id: string;
  memberId: string;
  userId: string;
  type: string;
  email: string;
  locale: Locale;
  emailInvalid: boolean;
  /** The request's human code, for the email's `detail` line. */
  requestCode: string | null;
  createdAt: Date;
}

/**
 * The rows the batcher still has to handle for one request.
 *
 * Joins through the membership to the user because the email address and the
 * language live on the *person*, not on the membership — and the composite key is
 * what keeps a notification's recipient inside its own tenant.
 */
export async function pendingNotifications(
  tx: Transaction,
  tenantId: string,
  requestId: string,
): Promise<PendingNotification[]> {
  const rows = await tx
    .select({
      id: notifications.id,
      memberId: notifications.recipientMemberId,
      type: notifications.type,
      createdAt: notifications.createdAt,
      userId: organizationMembers.userId,
      email: users.email,
      locale: users.locale,
      emailInvalid: users.emailInvalid,
      requestCode: maintenanceRequests.code,
    })
    .from(notifications)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.id, notifications.recipientMemberId),
        eq(organizationMembers.tenantId, notifications.tenantId),
      ),
    )
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    // Left, not inner: the notification carries its own request id, and a request
    // that no longer resolves must still produce an email (with no code) rather
    // than being silently dropped and left pending forever.
    .leftJoin(
      maintenanceRequests,
      and(
        eq(maintenanceRequests.id, notifications.requestId),
        eq(maintenanceRequests.tenantId, notifications.tenantId),
      ),
    )
    .where(
      and(
        eq(notifications.tenantId, tenantId),
        eq(notifications.requestId, requestId),
        isNull(notifications.mailedAt),
      ),
    )
    // Two digest jobs from overlapping windows can run at once. Locking the rows
    // makes the second wait, and under READ COMMITTED it re-checks `mailed_at` after
    // the first commits, so it sees nothing left rather than emailing the same rows.
    .for('update', { of: [notifications] });

  return rows.map((row) => ({ ...row, locale: row.locale as Locale }));
}

/**
 * Which of `types` this user still wants by email.
 *
 * Absent rows mean "enabled" — the table stores decisions, not a full matrix — so
 * this starts from the whole set and removes explicit opt-outs. A type not in the
 * result must not be emailed, but its in-app row stays: the channels are
 * independent (edge Q76).
 */
export async function emailEnabledTypes(
  tx: Transaction,
  userId: string,
  types: readonly string[],
): Promise<Set<string>> {
  if (types.length === 0) return new Set();

  const rows = await tx
    .select({ type: notificationPreferences.type, enabled: notificationPreferences.enabled })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.userId, userId),
        eq(notificationPreferences.channel, 'email'),
        inArray(notificationPreferences.type, [...types]),
      ),
    );

  const enabled = new Set(types);
  for (const row of rows) {
    if (!row.enabled) enabled.delete(row.type);
  }
  return enabled;
}

/** Stamps the rows that were handled, so the next pass does not repeat them. */
export async function markNotificationsMailed(
  tx: Transaction,
  tenantId: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;

  await tx
    .update(notifications)
    .set({ mailedAt: new Date() })
    .where(
      and(
        eq(notifications.tenantId, tenantId),
        inArray(notifications.id, [...ids]),
        isNull(notifications.mailedAt),
      ),
    );
}
