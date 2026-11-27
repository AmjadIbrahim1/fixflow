import { AppError } from '@fixflow/shared';
import { Router, type RequestHandler } from 'express';

import { createAuthRouter } from '../modules/auth/routes.js';
import {
  createMembershipsRouter,
  createOrganizationMembersRouter,
} from '../modules/memberships/routes.js';
import { createOrganizationsRouter } from '../modules/organizations/routes.js';

import type { AuthService } from '../modules/auth/service.js';
import type { SessionCookie } from '../modules/auth/session-cookie.js';
import type { MembershipService } from '../modules/memberships/service.js';
import type { OrganizationService } from '../modules/organizations/service.js';

/**
 * Services the API needs, injected at the composition root.
 *
 * Modules take their dependencies explicitly rather than reaching for a
 * singleton, which is what lets the integration tests build the same router with
 * a database in a container and a recording email queue.
 *
 * Each module is optional only because most tests exercise transport and probe
 * behaviour without a full stack. When one is missing its routes answer 500
 * `INTERNAL_ERROR` instead of 404 — a deployment that forgot to wire a module
 * should say so loudly, not look like a typo in the URL.
 */
export interface ApiDependencies {
  auth?: AuthService;
  organizations?: OrganizationService;
  memberships?: MembershipService;
  /** Required alongside the modules: their routes set and clear the session cookie. */
  sessionCookie?: SessionCookie;
}

/**
 * The versioned API router.
 *
 * Module routers (auth, organizations, memberships, properties, requests, work
 * orders, …) are mounted here as each one lands. Keeping a real mounted router
 * from the start means the prefix, the 404 boundary, and the OpenAPI base path
 * all stay consistent.
 *
 * `/organizations/:organizationId/members` is mounted *after* `/organizations`:
 * the organizations router has no route matching the longer path, so it calls
 * `next()` and both trees can share the prefix.
 */
export function createApiRouter(dependencies: ApiDependencies = {}): Router {
  const router = Router();

  /**
   * Echoes the parsed JSON body back.
   *
   * Exists so transport-level behaviour (body limits, malformed JSON, content
   * type handling) can be exercised end to end, and so the served OpenAPI
   * document has one route whose schema is generated rather than hand-written.
   * It reads nothing and stores nothing.
   */
  router.post('/echo', (req, res) => {
    res.status(200).json({ received: req.body ?? null });
  });

  const { auth, organizations, memberships, sessionCookie } = dependencies;

  router.use(
    '/auth',
    auth !== undefined && sessionCookie !== undefined
      ? createAuthRouter(auth, { cookie: sessionCookie })
      : unconfiguredModule('auth'),
  );

  router.use(
    '/organizations',
    organizations !== undefined && sessionCookie !== undefined
      ? createOrganizationsRouter(organizations, { cookie: sessionCookie })
      : unconfiguredModule('organizations'),
  );

  router.use(
    '/organizations/:organizationId/members',
    memberships !== undefined && sessionCookie !== undefined
      ? createOrganizationMembersRouter(memberships, { cookie: sessionCookie })
      : unconfiguredModule('memberships'),
  );

  router.use(
    '/memberships',
    memberships !== undefined && sessionCookie !== undefined
      ? createMembershipsRouter(memberships, { cookie: sessionCookie })
      : unconfiguredModule('memberships'),
  );

  return router;
}

function unconfiguredModule(name: string): RequestHandler {
  return (_req, _res, next) => {
    next(
      new AppError('INTERNAL_ERROR', 500, `The ${name} module is not configured on this server.`),
    );
  };
}
