import type {
  NotificationListResponse,
  NotificationPreferencesResponse,
  ReadAllNotificationsResponse,
  ReadNotificationResponse,
  UnreadCountResponse,
  UpdateNotificationPreferencesRequest,
} from '@fixflow/contracts';

import { api } from '@/lib/http';

/**
 * The inbox and preference endpoints (P8-T3) as the browser sees them.
 *
 * Every path is under `/organizations/:organizationId` because `requireTenant`
 * resolves the membership from the session with that parameter. Nothing here sends
 * a member id: "whose inbox" is the session's answer, not the client's.
 */
export interface NotificationListParams {
  cursor?: string;
  limit?: number;
  /** Only unread rows. Omitted means the whole inbox. */
  unread?: boolean;
}

export const notificationsApi = {
  list: (organizationId: string, query: NotificationListParams = {}) =>
    api.get<NotificationListResponse>(`/organizations/${organizationId}/me/notifications`, {
      query: {
        ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        // The API parses `unread` with a zod enum of the two strings, so a real
        // boolean would be a validation error rather than a filter.
        ...(query.unread !== undefined ? { unread: query.unread ? 'true' : 'false' } : {}),
      },
    }),

  unreadCount: (organizationId: string) =>
    api.get<UnreadCountResponse>(`/organizations/${organizationId}/me/notifications/unread-count`),

  markRead: (organizationId: string, notificationId: string) =>
    api.post<ReadNotificationResponse>(
      `/organizations/${organizationId}/me/notifications/${notificationId}/read`,
    ),

  markAllRead: (organizationId: string) =>
    api.post<ReadAllNotificationsResponse>(
      `/organizations/${organizationId}/me/notifications/read-all`,
    ),

  preferences: (organizationId: string) =>
    api.get<NotificationPreferencesResponse>(
      `/organizations/${organizationId}/me/notification-preferences`,
    ),

  updatePreferences: (organizationId: string, body: UpdateNotificationPreferencesRequest) =>
    api.patch<NotificationPreferencesResponse>(
      `/organizations/${organizationId}/me/notification-preferences`,
      { body },
    ),
};
