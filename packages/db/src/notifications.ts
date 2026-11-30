import { notificationDedupeKey } from '@fixflow/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { membersWithPermission, workOrderAssigneeMemberIds } from './recipients.js';
import { organizationMembers } from './schema/memberships.js';
import { notificationPreferences, notifications } from './schema/notifications.js';
import { maintenanceRequests } from './schema/requests.js';
import { users } from './schema/users.js';

import type { Transaction } from './tenant.js';
import type { Locale, NotificationType } from '@fixflow/shared';

/**
 * Notification reads and writes that belong to the database layer (P8-T3).
 *
 * They live here rather than in the worker or the API for the same reason the SLA
 * scan does: two processes need them and must not each keep a copy of the query.
 * The worker's digest processor reads through these; the API writes through
 * `notifyMembers` (inside a mutation's transaction) and reads its own inbox in the
 * service module. One insert-and-dedupe rule therefore serves every producer —
 * the API's mutation sites, the reminders sweep and the worker's SLA scan.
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

/**
 * Writes one row per recipient, returning only the rows that are new.
 *
 * This is the multi-recipient form of the producer the API already had. It exists
 * because the moment three call sites (a new request, a comment, an SLA breach)
 * each need "tell everyone who fits this description", the insert-and-dedupe rule
 * must not be re-implemented per call site: `on conflict do nothing` on
 * `(tenant, recipient, dedupe key)` is the whole idempotency guarantee, and one
 * copy of it drifting would either duplicate a message or silently drop one.
 *
 * `excludeMemberId` is the actor. Nobody is notified about the thing they just
 * did; the filter lives here rather than in each caller so a producer cannot
 * forget it.
 */
export interface NotifyMembersInput {
  tenantId: string;
  recipientMemberIds: readonly string[];
  type: NotificationType;
  requestId: string;
  /** Ids and short values only: never a URL, never a comment body (edge Q78). */
  payload: Record<string, string>;
  /** The row the message is about; with `version`, the dedupe identity. */
  entityId: string;
  version: string | number;
  /** The member who caused the event, if any. Never notified. */
  excludeMemberId?: string;
}

/** A notification that was actually inserted, ready to be published. */
export interface CreatedNotification {
  id: string;
  tenantId: string;
  recipientMemberId: string;
  type: NotificationType;
  requestId: string;
}

export async function notifyMembers(
  tx: Transaction,
  input: NotifyMembersInput,
): Promise<CreatedNotification[]> {
  const recipients = [...new Set(input.recipientMemberIds)].filter(
    (memberId) => memberId !== input.excludeMemberId,
  );
  if (recipients.length === 0) return [];

  const dedupeKey = notificationDedupeKey({
    type: input.type,
    entityId: input.entityId,
    version: input.version,
  });

  const inserted = await tx
    .insert(notifications)
    .values(
      recipients.map((recipientMemberId) => ({
        tenantId: input.tenantId,
        recipientMemberId,
        type: input.type,
        requestId: input.requestId,
        payload: input.payload,
        dedupeKey,
      })),
    )
    .onConflictDoNothing()
    .returning({
      id: notifications.id,
      tenantId: notifications.tenantId,
      recipientMemberId: notifications.recipientMemberId,
      type: notifications.type,
      requestId: notifications.requestId,
    });

  return inserted.map((row) => ({
    id: row.id,
    tenantId: row.tenantId,
    recipientMemberId: row.recipientMemberId,
    type: row.type as NotificationType,
    requestId: row.requestId ?? input.requestId,
  }));
}

/**
 * Tells the people who can act on a missed service level.
 *
 * It lives here rather than in `sla-scan.ts` for two reasons. The recipients are a
 * notification question — dispatchers and the live assignees — not an escalation
 * question, and keeping the insert beside the recipient queries means the scan does
 * not need to know either. There is also a test that reads the scan's source for
 * timeline event types; a notification `type:` literal in that file would make it
 * demand copy for an event the timeline never shows.
 *
 * The dedupe identity is `(request, reason, level)`: the scan's own unique
 * escalation row already guarantees one message per rung, and this key makes the
 * notification half idempotent even if a retry somehow got past that insert.
 */
export async function notifySlaBreach(
  tx: Transaction,
  input: { tenantId: string; requestId: string; level: number; reason: string },
): Promise<CreatedNotification[]> {
  const recipients = new Set<string>([
    ...(await membersWithPermission(tx, input.tenantId, 'request.assign')),
    ...(await workOrderAssigneeMemberIds(tx, input.tenantId, input.requestId)),
  ]);

  return notifyMembers(tx, {
    tenantId: input.tenantId,
    recipientMemberIds: [...recipients],
    type: 'sla_breached',
    requestId: input.requestId,
    payload: {
      requestId: input.requestId,
      level: String(input.level),
      reason: input.reason,
    },
    entityId: input.requestId,
    version: `${input.reason}:${input.level}`,
  });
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
