import { createOrganizationRequestSchema, organizationSearchQuerySchema } from '@fixflow/contracts';
import { Router } from 'express';

import { asyncHandler } from '../../lib/async-handler.js';
import { parseBody, parseQuery } from '../../lib/validate.js';

import type { SessionCookie } from '../auth/session-cookie.js';
import type { OrganizationService } from './service.js';

export interface OrganizationsRouterOptions {
  /** Reads the session cookie; the service resolves the caller from it. */
  cookie: SessionCookie;
}

/**
 * HTTP surface for organizations (P3-T8).
 *
 * `GET /search` is deliberately unauthenticated: it is the query a resident runs
 * before they belong anywhere. `POST /` creates a tenant, which requires a
 * session and is refused for anyone who already belongs to one.
 *
 * The router parses, delegates, and picks a status code. Every rule — including
 * the single-membership restriction — lives in the service, so it holds whether
 * the caller is this router, a job, or a test.
 */
export function createOrganizationsRouter(
  organizations: OrganizationService,
  options: OrganizationsRouterOptions,
): Router {
  const router = Router();

  router.get(
    '/search',
    asyncHandler(async (req, res) => {
      const query = parseQuery(organizationSearchQuerySchema, req.query);
      res.status(200).json(await organizations.search(query));
    }),
  );

  router.post(
    '/',
    asyncHandler(async (req, res) => {
      const input = parseBody(createOrganizationRequestSchema, req.body);
      const result = await organizations.create(options.cookie.read(req), input);

      // The session now points at a tenant, so the cookie is re-issued: same id,
      // new server-side payload. Without this the browser would keep a session
      // that still claims to belong nowhere until the next login.
      const sessionId = options.cookie.read(req);
      if (sessionId !== null) options.cookie.set(res, sessionId);

      res.status(201).json(result);
    }),
  );

  return router;
}
