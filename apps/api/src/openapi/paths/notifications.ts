import {
  notificationListResponseSchema,
  notificationPreferencesResponseSchema,
  readAllNotificationsResponseSchema,
  readNotificationResponseSchema,
  unreadCountResponseSchema,
  updateNotificationPreferencesRequestSchema,
} from '@fixflow/contracts';
import { z } from 'zod';

// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entries for the notification inbox (P8-T3). */
const NotificationListResponse = notificationListResponseSchema.openapi('NotificationListResponse');
const UnreadCountResponse = unreadCountResponseSchema.openapi('UnreadCountResponse');
const ReadNotificationResponse = readNotificationResponseSchema.openapi('ReadNotificationResponse');
const ReadAllNotificationsResponse = readAllNotificationsResponseSchema.openapi(
  'ReadAllNotificationsResponse',
);
const NotificationPreferencesResponse = notificationPreferencesResponseSchema.openapi(
  'NotificationPreferencesResponse',
);
const UpdateNotificationPreferencesRequest = updateNotificationPreferencesRequestSchema.openapi(
  'UpdateNotificationPreferencesRequest',
);

const OrganizationParams = z
  .object({ organizationId: z.string().uuid() })
  .openapi('NotificationOrganizationParams');
const NotificationParams = z
  .object({ organizationId: z.string().uuid(), notificationId: z.string().uuid() })
  .openapi('NotificationPathParams');

/**
 * The inbox and its preferences (P8-T3).
 *
 * Every operation is the caller's own data: there is no "read somebody else's"
 * variant to document, and no permission beyond a live membership. The
 * preferences are documented as **global per user** because that is the decision
 * (edge Q73) — the organization in the path is what authorises the call, not what
 * scopes the rows.
 */
export function registerNotificationPaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });
  const ValidationError = errorResponse('The request did not satisfy the contract.');
  const NoSession = errorResponse('`SESSION_EXPIRED`: sign in again.');
  const GuardError = errorResponse(
    '`MEMBERSHIP_PENDING` or `MEMBERSHIP_REJECTED`: the caller is not an active member.',
  );
  const NotFound = errorResponse('`NOT_FOUND`: no such notification for this caller.');

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/me/notifications',
    tags: ['Notifications'],
    summary: 'List my notifications',
    description:
      'Newest first, keyset-paginated. Only rows addressed to the caller’s membership are returned: the recipient is resolved from the session, never from the query string.',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      query: z
        .object({
          cursor: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
          unread: z.enum(['true', 'false']).optional(),
        })
        .openapi('NotificationListQuery'),
    },
    responses: {
      200: {
        description: 'One page of the caller’s inbox.',
        content: { 'application/json': { schema: NotificationListResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/me/notifications/unread-count',
    tags: ['Notifications'],
    summary: 'Count my unread notifications',
    description:
      'Unbounded by the page size on purpose: a badge that stops at twenty-five is a badge that lies once somebody has twenty-six.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The unread count.',
        content: { 'application/json': { schema: UnreadCountResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/me/notifications/read-all',
    tags: ['Notifications'],
    summary: 'Mark every unread notification read',
    description: 'Returns how many rows this call changed, so a client can report a real number.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'How many rows were marked.',
        content: { 'application/json': { schema: ReadAllNotificationsResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/organizations/{organizationId}/me/notifications/{notificationId}/read',
    tags: ['Notifications'],
    summary: 'Mark one notification read',
    description:
      'Another member’s notification answers `404`, exactly like a missing one: the endpoint must not become an existence oracle inside a tenant.',
    security: [{ sessionCookie: [] }],
    request: { params: NotificationParams },
    responses: {
      200: {
        description: 'The notification, now read.',
        content: { 'application/json': { schema: ReadNotificationResponse } },
      },
      401: NoSession,
      403: GuardError,
      404: NotFound,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/organizations/{organizationId}/me/notification-preferences',
    tags: ['Notifications'],
    summary: 'Read my notification preferences',
    description:
      'A complete matrix: every event type × every channel, with `enabled: true` where the person has expressed no preference. Preferences are keyed on the user (edge Q73), so the organization in the path authorises the call rather than scoping the rows.',
    security: [{ sessionCookie: [] }],
    request: { params: OrganizationParams },
    responses: {
      200: {
        description: 'The caller’s preference matrix.',
        content: { 'application/json': { schema: NotificationPreferencesResponse } },
      },
      401: NoSession,
      403: GuardError,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/organizations/{organizationId}/me/notification-preferences',
    tags: ['Notifications'],
    summary: 'Change my notification preferences',
    description:
      'Upserts one or more decisions in a single transaction and returns the resulting matrix. A channel opt-out suppresses only that channel: turning off email keeps the in-app rows (edge Q76).',
    security: [{ sessionCookie: [] }],
    request: {
      params: OrganizationParams,
      body: {
        content: { 'application/json': { schema: UpdateNotificationPreferencesRequest } },
      },
    },
    responses: {
      200: {
        description: 'The updated matrix.',
        content: { 'application/json': { schema: NotificationPreferencesResponse } },
      },
      400: ValidationError,
      401: NoSession,
      403: GuardError,
    },
  });
}
