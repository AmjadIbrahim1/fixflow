import { Router } from 'express';

import { asyncHandler } from '../lib/async-handler.js';
import { getTenantAuth } from '../middleware/auth-context.js';
import { requireTenant } from '../middleware/require-tenant.js';

import type { SessionCookie } from '../modules/auth/session-cookie.js';
import type { MembershipService } from '../modules/memberships/service.js';
import type { RealtimeTicketStore } from './tickets.js';
import type { RealtimeTicketResponse } from '@fixflow/contracts';

export interface RealtimeRouterOptions {
  cookie: SessionCookie;
  members: MembershipService;
  tickets: RealtimeTicketStore;
}

/**
 * The realtime bootstrap route (P8-T4, ruling R14).
 *
 * `POST /realtime/ticket` is the only HTTP surface of the socket layer, and its
 * shape is the security design:
 *
 *   - It sits **behind `requireTenant` with no path parameter**, so the tenant
 *     comes from the session's active tenant and the membership — not from
 *     anything the caller can type.
 *   - The claims written into the ticket are the guard's resolved context
 *     (`getTenantAuth`), so the socket's permission set is the same one the REST
 *     API enforces. There is no second resolution and nothing to drift.
 *   - It answers `201` with a ticket and its expiry. The ticket is single-use and
 *     lives sixty seconds; a client that loses the race fetches another one.
 *
 * It issues nothing to a caller without a live membership: `requireTenant`
 * answers 401/404/403 before the handler runs.
 */
export function createRealtimeRouter(options: RealtimeRouterOptions): Router {
  const router = Router();
  const tenantGuard = requireTenant(options.members, { cookie: options.cookie });

  router.post(
    '/ticket',
    tenantGuard,
    asyncHandler(async (req, res) => {
      const auth = getTenantAuth(req);

      const issued = await options.tickets.issue({
        userId: auth.userId,
        tenantId: auth.tenantId,
        membershipId: auth.membershipId,
        sessionId: auth.sessionId,
        permissions: [...auth.permissions],
      });

      const body: RealtimeTicketResponse = { ticket: issued.ticket, expiresAt: issued.expiresAt };
      res.status(201).json(body);
    }),
  );

  return router;
}
