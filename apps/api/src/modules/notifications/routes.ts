import {
  notificationListQuerySchema,
  updateNotificationPreferencesRequestSchema,
} from '@fixflow/contracts';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseQuery, parseParam } from '../../lib/validate.js';
import { getAuth, getTenantScope } from '../../middleware/auth-context.js';
import { requireTenant } from '../../middleware/require-tenant.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from '../memberships/service.js';
import type { NotificationService } from './service.js';

const uuidParam = z.string().uuid();

export interface NotificationRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
}

/**
 * The notification inbox and preference routes (P8-T3).
 *
 * Every route is scoped to the **session**: the inbox by the membership
 * `requireTenant` resolved, the preferences by the user id from the session. None
 * of them accepts a user or member id from the body or the path, which is what
 * makes "somebody else's notifications" unreachable rather than merely refused.
 *
 * No permission is required beyond a live membership: these are the caller's own
 * rows. A resident holding no grants at all still has an inbox.
 */
export function createNotificationRouter(
  service: NotificationService,
  options: NotificationRouterOptions,
): Router {
  const router = Router({ mergeParams: true });
  const tenantGuard = requireTenant(options.members, {
    cookie: options.cookie,
    param: 'organizationId',
  });

  router.get(
    '/me/notifications',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const query = parseQuery(notificationListQuerySchema, req.query);
      res.status(200).json(await service.list(getTenantScope(req), query, getAuth(req).userId));
    }),
  );

  router.get(
    '/me/notifications/unread-count',
    tenantGuard,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.unreadCount(getTenantScope(req), getAuth(req).userId));
    }),
  );

  router.post(
    '/me/notifications/read-all',
    tenantGuard,
    asyncHandler(async (req, res) => {
      res.status(200).json(await service.markAllRead(getTenantScope(req)));
    }),
  );

  router.post(
    '/me/notifications/:notificationId/read',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const notificationId = parseParam(uuidParam, req.params['notificationId']);
      res.status(200).json(await service.markRead(getTenantScope(req), notificationId));
    }),
  );

  router.get(
    '/me/notification-preferences',
    tenantGuard,
    asyncHandler(async (req, res) => {
      // The session user, never a body field: preferences are global per person
      // (edge Q73), so the only correct subject is the caller.
      res.status(200).json(await service.getPreferences(getAuth(req).userId));
    }),
  );

  router.patch(
    '/me/notification-preferences',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const input = parseBody(updateNotificationPreferencesRequestSchema, req.body);
      res.status(200).json(await service.updatePreferences(getAuth(req).userId, input));
    }),
  );

  return router;
}
