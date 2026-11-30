import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizationMembers } from './memberships.js';
import { organizations } from './organizations.js';
import { users } from './users.js';

/**
 * In-app notifications (P8-T3).
 *
 * Three decisions are worth reading before the columns:
 *
 *  1. **The recipient is a membership, not a user.** A notification belongs to a
 *     tenant, and the composite foreign key on `(tenant_id, recipient_member_id)`
 *     makes "this tenant's row points at this tenant's member" a database fact. A
 *     user id would be simpler and wrong: nothing would stop a tenant A row from
 *     naming a person who only belongs to tenant B.
 *  2. **`dedupe_key` is the no-duplicate rule.** The unique index
 *     `(tenant_id, recipient_member_id, dedupe_key)` is what makes a retried
 *     mutation produce one row instead of two — the producer inserts with
 *     `on conflict do nothing` and treats "no row returned" as "already told".
 *     Without it, every retry of a request update is a second notification and,
 *     through the batcher, a second email (edge Q75).
 *  3. **`emailed_at` is per row, not per batch.** The email side is debounced
 *     (edge Q76): rows accumulate, a delayed job picks up everything still null,
 *     sends one message, and stamps exactly the rows it included. If the send
 *     fails, nothing is stamped and the retry picks them up again.
 *
 * `payload` holds ids and short values only — a request id, a code, a status. It
 * deliberately never holds a signed URL (they expire in minutes) or a comment body
 * (edge Q78: an internal note must not reach a resident through any channel).
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    recipientMemberId: uuid('recipient_member_id').notNull(),
    /** One of `NOTIFICATION_TYPES`; checked so a typo cannot become a row. */
    type: text('type').notNull(),
    /**
     * The request this is about.
     *
     * A real column rather than a key inside `payload`, because the batcher filters
     * on it (`pending rows for this request`) and a link target read out of JSONB
     * would be a second, untyped copy of the same fact. Kept nullable so an event
     * that is not about a request — a future membership notice — does not need a
     * fake id.
     */
    requestId: uuid('request_id'),
    payload: jsonb('payload')
      .notNull()
      .default(sql`'{}'::jsonb`),
    dedupeKey: text('dedupe_key').notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    mailedAt: timestamp('emailed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'notifications_tenant_recipient_fk',
      columns: [table.tenantId, table.recipientMemberId],
      foreignColumns: [organizationMembers.tenantId, organizationMembers.id],
    }),
    unique('notifications_tenant_recipient_dedupe_unique').on(
      table.tenantId,
      table.recipientMemberId,
      table.dedupeKey,
    ),
    index('notifications_inbox_idx').on(table.tenantId, table.recipientMemberId, table.createdAt),
    /** The batcher asks "what is still unsent for this request?". */
    index('notifications_request_pending_idx')
      .on(table.tenantId, table.requestId)
      .where(sql`${table.mailedAt} is null`),
    /** Drives the batcher: only unstamped rows are of interest to it. */
    index('notifications_pending_email_idx')
      .on(table.tenantId, table.mailedAt)
      .where(sql`${table.mailedAt} is null`),
    check(
      'notifications_type_known',
      sql`${table.type} in (
        'request_created',
        'request_status_changed',
        'request_comment',
        'work_order_assigned',
        'work_order_status_changed',
        'work_order_reminder',
        'request_resolution_reminder',
        'sla_breached'
      )`,
    ),
    check(
      'notifications_dedupe_key_not_blank',
      sql`length(btrim(${table.dedupeKey})) between 1 and 200`,
    ),
  ],
);

export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;

/**
 * Which channel a person wants for which event (P8-T3, edge Q73).
 *
 * **Global per user, deliberately.** Q73 names the key as
 * `(user, event type, channel)`, and the shape matches the meaning: a preference
 * is a property of the person, not of one membership. A tenant-scoped copy would
 * mean somebody who turns off "comment" emails in one organization still receives
 * them in another, and two rows would have to be kept in sync for one decision.
 *
 * The cost is that row-level security cannot protect this table — it has no tenant
 * to isolate by, exactly like `users`. The protection is therefore explicit:
 * every query filters on the **session** user id, no route accepts a user id, and
 * an integration test proves one user cannot read or write another's preferences.
 * Absent rows mean "enabled": the table stores decisions, not a full matrix, so a
 * new notification type does not need a migration to be opt-out-able.
 */
export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    channel: text('channel').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('notification_preferences_user_type_channel_unique').on(
      table.userId,
      table.type,
      table.channel,
    ),
    check(
      'notification_preferences_type_known',
      sql`${table.type} in (
        'request_created',
        'request_status_changed',
        'request_comment',
        'work_order_assigned',
        'work_order_status_changed',
        'work_order_reminder',
        'request_resolution_reminder',
        'sla_breached'
      )`,
    ),
    check('notification_preferences_channel_known', sql`${table.channel} in ('in_app', 'email')`),
  ],
);

export type NotificationPreference = typeof notificationPreferences.$inferSelect;
export type NewNotificationPreference = typeof notificationPreferences.$inferInsert;
