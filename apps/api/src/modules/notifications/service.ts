import {
  withTenant,
  type Database,
  type Transaction,
  notificationPreferences,
  notifications,
  type Notification,
} from '@fixflow/db';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from '@fixflow/shared';
import { and, desc, eq, isNull, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';

import { decodeCursor, DEFAULT_PAGE_SIZE, paginate } from '../../lib/cursor.js';
import { notFound } from '../../lib/tenant-rows.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  NotificationListQuery,
  NotificationListResponse,
  NotificationPreference,
  NotificationPreferencesResponse,
  ReadAllNotificationsResponse,
  ReadNotificationResponse,
  UnreadCountResponse,
  UpdateNotificationPreferencesRequest,
} from '@fixflow/contracts';

/**
 * The notification inbox and its preferences (P8-T3).
 *
 * Three rules shape it:
 *
 *  1. **The reader is the recipient.** Every query is scoped to
 *     `scope.membershipId` — the membership `requireTenant` resolved from the
 *     session — and never to an id from the request. Somebody else's notification
 *     id answers `404`, the same answer a missing one gives, so the endpoint is not
 *     an existence oracle across members.
 *  2. **Preferences are about the person, not the membership** (edge Q73). They are
 *     keyed on the session *user*, which means the tenant parameter is accepted (the
 *     route is mounted under one) but deliberately unused: an opt-out follows the
 *     person into any organization they join.
 *  3. **A preference is a decision, not a row.** The table stores only "off"
 *     decisions it has been told about; `getPreferences` materialises the full
 *     matrix with `enabled: true` as the default so a client never has to know it.
 */
export interface NotificationServiceOptions {
  db: Database;
  now?: () => Date;
}

export class NotificationService {
  private readonly db: Database;
  private readonly now: () => Date;

  constructor(options: NotificationServiceOptions) {
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
  }

  /** The caller's inbox, newest first, keyset-paginated. */
  async list(
    scope: TenantScope,
    query: NotificationListQuery,
    userId: string,
  ): Promise<NotificationListResponse> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const hidden = await disabledInAppTypes(tx, userId);
      const rows = await tx
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.tenantId, scope.tenantId),
            eq(notifications.recipientMemberId, scope.membershipId),
            ...(query.unread === true ? [isNull(notifications.readAt)] : []),
            // The in-app half of edge Q73. It is applied at read time as well as
            // being a stored decision, so turning a type off hides the rows that
            // already exist instead of leaving a setting that does nothing.
            ...(hidden.length === 0 ? [] : [notInArray(notifications.type, hidden)]),
            // Keyset on (created_at, id): `id` breaks a tie between two rows written
            // in the same millisecond, which a burst of notifications does produce.
            ...(cursor === null ? [] : [afterCursor(cursor)]),
          ),
        )
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(limit + 1);

      return paginate(rows, limit, (row) => mapNotification(row));
    });
  }

  /**
   * Unread rows for the caller.
   *
   * A different query from `list({unread: true})` on purpose: the badge must not
   * be limited by a page size, and the plan's test asserts the count equals the
   * rows the list would return — which is why both use the same predicate.
   */
  async unreadCount(scope: TenantScope, userId: string): Promise<UnreadCountResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const hidden = await disabledInAppTypes(tx, userId);
      const [row] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(
          and(
            eq(notifications.tenantId, scope.tenantId),
            eq(notifications.recipientMemberId, scope.membershipId),
            isNull(notifications.readAt),
            ...(hidden.length === 0 ? [] : [notInArray(notifications.type, hidden)]),
          ),
        );

      return { count: row?.count ?? 0 };
    });
  }

  /**
   * Marks one notification read.
   *
   * Conditioning the update on the recipient is what makes somebody else's id a
   * `404` rather than a silent success: zero rows updated is indistinguishable
   * from "no such row", which is the point.
   */
  async markRead(scope: TenantScope, notificationId: string): Promise<ReadNotificationResponse> {
    const now = this.now();

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const [row] = await tx
        .update(notifications)
        .set({ readAt: now })
        .where(
          and(
            eq(notifications.tenantId, scope.tenantId),
            eq(notifications.id, notificationId),
            eq(notifications.recipientMemberId, scope.membershipId),
          ),
        )
        .returning({ id: notifications.id, readAt: notifications.readAt });

      if (!row) throw notFound('الإشعار غير موجود.');

      return { id: row.id, readAt: (row.readAt ?? now).toISOString() };
    });
  }

  /** Marks every unread notification read, reporting how many changed. */
  async markAllRead(scope: TenantScope): Promise<ReadAllNotificationsResponse> {
    const now = this.now();

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const updated = await tx
        .update(notifications)
        .set({ readAt: now })
        .where(
          and(
            eq(notifications.tenantId, scope.tenantId),
            eq(notifications.recipientMemberId, scope.membershipId),
            isNull(notifications.readAt),
          ),
        )
        .returning({ id: notifications.id });

      return { read: updated.length };
    });
  }

  /**
   * The caller's preferences, as a complete matrix.
   *
   * `userId` comes from the session (see the route); there is no parameter for it
   * anywhere in this class, which is what makes "read somebody else's preferences"
   * impossible rather than merely unimplemented.
   */
  async getPreferences(userId: string): Promise<NotificationPreferencesResponse> {
    const rows = await withTenantless(this.db, (tx) =>
      tx.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId)),
    );

    const stored = new Map(rows.map((row) => [`${row.type}:${row.channel}`, row.enabled] as const));

    const data: NotificationPreference[] = [];
    for (const type of NOTIFICATION_TYPES) {
      for (const channel of NOTIFICATION_CHANNELS) {
        data.push({
          type,
          channel,
          enabled: stored.get(`${type}:${channel}`) ?? true,
        });
      }
    }

    return { data };
  }

  /** Upserts decisions. One transaction, so a half-applied matrix is impossible. */
  async updatePreferences(
    userId: string,
    input: UpdateNotificationPreferencesRequest,
  ): Promise<NotificationPreferencesResponse> {
    const now = this.now();

    await withTenantless(this.db, async (tx) => {
      for (const preference of input.preferences) {
        await tx
          .insert(notificationPreferences)
          .values({
            userId,
            type: preference.type,
            channel: preference.channel,
            enabled: preference.enabled,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              notificationPreferences.userId,
              notificationPreferences.type,
              notificationPreferences.channel,
            ],
            set: { enabled: preference.enabled, updatedAt: now },
          });
      }
    });

    return this.getPreferences(userId);
  }
}

/**
 * The in-app types this person turned off.
 *
 * The preference matrix is global per user (edge Q73), so the subject is the session
 * user rather than the membership. Reading is filtered by this list and so is the
 * badge: a hidden row must not be counted, or the bell would point at an inbox entry
 * its own list refuses to show.
 */
async function disabledInAppTypes(tx: Transaction, userId: string): Promise<NotificationType[]> {
  const rows = await tx
    .select({ type: notificationPreferences.type })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.userId, userId),
        eq(notificationPreferences.channel, 'in_app'),
        eq(notificationPreferences.enabled, false),
      ),
    );
  return rows.map((row) => row.type as NotificationType);
}

/**
 * Runs `fn` for a table with no tenant to isolate by.
 *
 * `notification_preferences` is global on purpose (a person's opt-out is not a
 * tenant's property), so it cannot use `withTenant` and does not need
 * `withoutTenant` either: every statement here is filtered by `user_id` taken from
 * the session. This wrapper exists so the absence of a tenant is a visible,
 * documented decision at each call site rather than an accidental pool query.
 */
async function withTenantless<T>(db: Database, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx));
}

/** The keyset predicate for one page boundary. */
function afterCursor(cursor: { t: string; i: string }): SQL {
  const at = new Date(cursor.t);

  return (
    or(
      lt(notifications.createdAt, at),
      and(eq(notifications.createdAt, at), lt(notifications.id, cursor.i)),
    ) ?? sql`false`
  );
}

function mapNotification(row: Notification) {
  return {
    id: row.id,
    type: row.type as NotificationType,
    payload: row.payload as Record<string, unknown>,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Exported for the producers, so a `channel` typo is a compile error. */
export type { NotificationChannel };
