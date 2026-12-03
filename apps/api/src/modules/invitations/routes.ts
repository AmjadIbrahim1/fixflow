import {
  acceptInvitationRequestSchema,
  createInvitationRequestSchema,
  invitationPreviewRequestSchema,
} from '@fixflow/contracts';
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseParam } from '../../lib/validate.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { InvitationService } from './service.js';

const uuidParam = z.string().uuid();

export interface InvitationsRouterOptions {
  cookie: SessionCookie;
}

/**
 * The administration surface: who is invited, and with which role (P10-T2).
 *
 * Mounted at `/organizations/:organizationId/invitations`. Every route needs
 * `member.manage`, and the service reloads the caller's permissions rather than
 * trusting the guard middleware alone — the same reasoning as the roster.
 */
export function createOrganizationInvitationsRouter(
  invitations: InvitationService,
  options: InvitationsRouterOptions,
): Router {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      res.status(200).json(await invitations.list(options.cookie.read(req), organizationId));
    }),
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      const input = parseBody(createInvitationRequestSchema, req.body ?? {});
      res
        .status(201)
        .json(await invitations.create(options.cookie.read(req), organizationId, input));
    }),
  );

  /**
   * Resend is a `POST` on the existing invitation rather than a second create:
   * it is the same offer, and the service revokes the previous link so exactly
   * one works (edgeCases Q12).
   */
  router.post(
    '/:invitationId/resend',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      const invitationId = parseParam(uuidParam, req.params['invitationId']);
      res
        .status(200)
        .json(await invitations.resend(options.cookie.read(req), organizationId, invitationId));
    }),
  );

  router.delete(
    '/:invitationId',
    asyncHandler(async (req, res) => {
      const organizationId = parseParam(uuidParam, req.params['organizationId']);
      const invitationId = parseParam(uuidParam, req.params['invitationId']);
      await invitations.revoke(options.cookie.read(req), organizationId, invitationId);
      res.status(204).end();
    }),
  );

  return router;
}

/**
 * The public surface: what a link holder may see, and the acceptance itself.
 *
 * No session and no tenant: the token is the authority, and discovering the
 * tenant is exactly what the lookup does. `preview` exists so the page can ask
 * "choose a password or sign in?" without guessing — an existing account must not
 * be told to invent a second password for the same person.
 */
export function createPublicInvitationsRouter(invitations: InvitationService): Router {
  const router = Router();

  router.post(
    '/preview',
    asyncHandler(async (req, res) => {
      const input = parseBody(invitationPreviewRequestSchema, req.body ?? {});
      res.status(200).json(await invitations.preview(input));
    }),
  );

  router.post(
    '/accept',
    asyncHandler(async (req, res) => {
      const input = parseBody(acceptInvitationRequestSchema, req.body ?? {});
      res.status(200).json(await invitations.accept(input));
    }),
  );

  return router;
}
