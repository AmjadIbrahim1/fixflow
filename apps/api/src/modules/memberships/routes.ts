import { approveMemberRequestSchema, joinRequestSchema } from '@fixflow/contracts';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam } from '../../lib/validate.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { MembershipService } from './service.js';

const uuidParam = z.string().uuid();

export interface MembershipsRouterOptions {
  cookie: SessionCookie;
}

/**
 * HTTP surface for the caller's own membership (P3-T8).
 *
 * `GET /me` answers `{ data: null }` for a verified user who belongs to nothing
 * yet — that is the first-run state, not an error. `POST /join` answers 202 with
 * the uniform "we will tell you" body, because whether the request created a row
 * or was refused by the single-membership rule is already answered by status.
 */
export function createMembershipsRouter(
  members: MembershipService,
  options: MembershipsRouterOptions,
): Router {
  const router = Router();

  router.get(
    '/me',
    asyncHandler(async (req, res) => {
      res.status(200).json(await members.me(options.cookie.read(req)));
    }),
  );

  router.post(
    '/join',
    asyncHandler(async (req, res) => {
      const input = parseBody(joinRequestSchema, req.body);
      await members.join(options.cookie.read(req), input);
      res.status(202).json({ accepted: true });
    }),
  );

  return router;
}

/**
 * Member actions, scoped to the organization in the path.
 *
 * The path carries the tenant because the target membership has to be found
 * *before* any tenant context exists, and looking it up by id alone would need a
 * cross-tenant read. Authority is still the caller's own membership in that
 * tenant: a forged organization id resolves to a 404, never to someone else's
 * roster.
 */
export function createOrganizationMembersRouter(
  members: MembershipService,
  options: MembershipsRouterOptions,
): Router {
  const router = Router({ mergeParams: true });

  router.post(
    '/:membershipId/approve',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      const membershipId = parseParam(uuidParam, req.params['membershipId']);
      const input = parseBody(approveMemberRequestSchema, req.body ?? {});
      res
        .status(200)
        .json(await members.approve(options.cookie.read(req), organizationId, membershipId, input));
    }),
  );

  router.post(
    '/:membershipId/reject',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      const membershipId = parseParam(uuidParam, req.params['membershipId']);
      res
        .status(200)
        .json(await members.reject(options.cookie.read(req), organizationId, membershipId));
    }),
  );

  router.delete(
    '/:membershipId',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      const membershipId = parseParam(uuidParam, req.params['membershipId']);
      await members.remove(options.cookie.read(req), organizationId, membershipId);
      res.status(204).end();
    }),
  );

  return router;
}
