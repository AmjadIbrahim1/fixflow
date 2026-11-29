import { NOTIFICATION_CHANNELS, NOTIFICATION_TYPES } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Notification contracts (P8-T3).
 *
 * Shared by the API, the generated OpenAPI document and the client, which is the
 * rule for every shape in this package: a field that exists on one side only is a
 * comment.
 */

export const notificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export const notificationChannelSchema = z.enum(NOTIFICATION_CHANNELS);

/**
 * One row of the inbox.
 *
 * `payload` is deliberately opaque to the contract: it holds ids and short values
 * that differ per type (`requestId` here, `workOrderId` there), and a closed shape
 * would need a union that grows with every event. The client renders `type` and
 * links using the ids it knows, and the API never puts a URL or a comment body in
 * it (edge Q78).
 */
export const notificationSummarySchema = z.object({
  id: z.string().uuid(),
  type: notificationTypeSchema,
  payload: z.record(z.unknown()),
  readAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export type NotificationSummary = z.infer<typeof notificationSummarySchema>;

export const notificationListQuerySchema = z
  .object({
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    /** `true` returns only unread rows; anything else is a validation error. */
    unread: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict();

export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;

export const notificationListResponseSchema = z.object({
  data: z.array(notificationSummarySchema),
  nextCursor: z.string().nullable(),
});

export type NotificationListResponse = z.infer<typeof notificationListResponseSchema>;

export const unreadCountResponseSchema = z.object({
  count: z.number().int().nonnegative(),
});

export type UnreadCountResponse = z.infer<typeof unreadCountResponseSchema>;

export const readNotificationResponseSchema = z.object({
  id: z.string().uuid(),
  readAt: z.string().datetime(),
});

export type ReadNotificationResponse = z.infer<typeof readNotificationResponseSchema>;

export const readAllNotificationsResponseSchema = z.object({
  /** How many unread rows this call actually changed. */
  read: z.number().int().nonnegative(),
});

export type ReadAllNotificationsResponse = z.infer<typeof readAllNotificationsResponseSchema>;

/**
 * One preference.
 *
 * Absent rows mean "enabled", so `GET` materialises the full matrix rather than
 * returning only the stored decisions: a client that has to know the default is a
 * client that will eventually guess it wrong, and a new event type would then be
 * silently off for everybody.
 */
export const notificationPreferenceSchema = z.object({
  type: notificationTypeSchema,
  channel: notificationChannelSchema,
  enabled: z.boolean(),
});

export type NotificationPreference = z.infer<typeof notificationPreferenceSchema>;

export const notificationPreferencesResponseSchema = z.object({
  data: z.array(notificationPreferenceSchema),
});

export type NotificationPreferencesResponse = z.infer<typeof notificationPreferencesResponseSchema>;

export const updateNotificationPreferencesRequestSchema = z
  .object({
    preferences: z.array(notificationPreferenceSchema).min(1).max(50),
  })
  .strict();

export type UpdateNotificationPreferencesRequest = z.infer<
  typeof updateNotificationPreferencesRequestSchema
>;
