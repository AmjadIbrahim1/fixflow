import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { notificationsApi, type NotificationListParams } from './notifications-api';

import type { UpdateNotificationPreferencesRequest } from '@fixflow/contracts';

/**
 * Query keys for the inbox.
 *
 * The organization id is in every key for the same reason the request hooks carry
 * it: without it the next person who signs in is served the previous tenant's
 * inbox from cache. The preferences key deliberately carries **no** organization:
 * a preference belongs to the person, not the membership (edge Q73), so switching
 * tenants must not refetch or invalidate it.
 */
export const notificationKeys = {
  all: ['notifications'] as const,
  list: (organizationId: string, params: NotificationListParams) =>
    ['notifications', organizationId, 'list', params] as const,
  unreadCount: (organizationId: string) =>
    ['notifications', organizationId, 'unread-count'] as const,
  preferences: ['notification-preferences'] as const,
};

/**
 * The inbox page.
 *
 * `staleTime` is longer than the app default on purpose: this query is refreshed
 * by realtime events (`useRealtimeInvalidation`) and by opening the panel, not by
 * polling. A bell that refetches every 30 s while nothing happens is a query per
 * tab per half-minute for no information.
 */
export function useNotifications(
  organizationId: string | undefined,
  params: NotificationListParams = {},
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: notificationKeys.list(organizationId ?? 'none', params),
    // The bell passes `enabled: false` while its panel is closed: the unread count
    // is the number it renders, and the list is one click away from being needed.
    enabled: (options.enabled ?? true) && organizationId !== undefined,
    staleTime: 60_000,
    queryFn: () => notificationsApi.list(organizationId as string, params),
  });
}

/** The number on the bell. Same refresh story as the list. */
export function useUnreadCount(organizationId: string | undefined) {
  return useQuery({
    queryKey: notificationKeys.unreadCount(organizationId ?? 'none'),
    enabled: organizationId !== undefined,
    staleTime: 60_000,
    queryFn: () => notificationsApi.unreadCount(organizationId as string),
  });
}

/**
 * The full inbox, paginated by cursor.
 *
 * Keyset pagination is what the API offers, so this is an infinite query with the
 * cursor as its page parameter rather than a page-number cache: appending pages is
 * the only thing a keyset cursor supports without skipping rows when a new
 * notification arrives between two requests.
 */
export function useNotificationFeed(organizationId: string | undefined, unreadOnly: boolean) {
  return useInfiniteQuery({
    queryKey: [...notificationKeys.all, organizationId ?? 'none', 'feed', unreadOnly],
    enabled: organizationId !== undefined,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      notificationsApi.list(organizationId as string, {
        limit: 20,
        unread: unreadOnly,
        ...(pageParam === undefined ? {} : { cursor: pageParam }),
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

/**
 * Mutations.
 *
 * Both invalidate the inbox tree rather than one key: marking one row read changes
 * the unread count, and marking everything read changes every list. The POST is
 * not optimistic — a read flag is not worth a rollback path — but the refetch is
 * the same round trip either way, so the panel does not visibly wait.
 */
export function useNotificationMutations(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  const organization = (): string => {
    if (organizationId === undefined) {
      throw new Error('notification mutation without an active organization');
    }
    return organizationId;
  };
  const invalidate = () => queryClient.invalidateQueries({ queryKey: notificationKeys.all });

  const markRead = useMutation({
    mutationFn: (notificationId: string) =>
      notificationsApi.markRead(organization(), notificationId),
    onSuccess: invalidate,
  });

  const markAllRead = useMutation({
    mutationFn: () => notificationsApi.markAllRead(organization()),
    onSuccess: invalidate,
  });

  return { markRead, markAllRead };
}

/** The full preference matrix, materialised server-side so defaults are never guessed. */
export function useNotificationPreferences(organizationId: string | undefined) {
  return useQuery({
    queryKey: notificationKeys.preferences,
    enabled: organizationId !== undefined,
    queryFn: () => notificationsApi.preferences(organizationId as string),
  });
}

/**
 * Writes the whole matrix back.
 *
 * The API takes an array because a preference screen saves several decisions at
 * once; a per-row endpoint would need twelve round trips, each with its own
 * failure to report. Invalidation is skipped in favour of writing the response
 * into the cache: the server echoes exactly what it stored, which is the state the
 * screen should show.
 */
export function useUpdateNotificationPreferences(organizationId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateNotificationPreferencesRequest) => {
      if (organizationId === undefined) {
        throw new Error('preference update without an active organization');
      }
      return notificationsApi.updatePreferences(organizationId, body);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(notificationKeys.preferences, data);
    },
  });
}
