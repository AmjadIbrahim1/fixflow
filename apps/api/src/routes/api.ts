import { AppError } from '@fixflow/shared';
import { Router, type RequestHandler } from 'express';

import { rejectTenantInBody } from '../middleware/tenant-in-body.js';
import { createAssetsRouter } from '../modules/assets/routes.js';
import { createAuthRouter } from '../modules/auth/routes.js';
import {
  createMembershipsRouter,
  createOrganizationMembersRouter,
} from '../modules/memberships/routes.js';
import { createOrganizationsRouter } from '../modules/organizations/routes.js';
import { createPropertiesRouter } from '../modules/properties/routes.js';

import type { AssetService } from '../modules/assets/service.js';
import type { AuthService } from '../modules/auth/service.js';
import type { SessionCookie } from '../modules/auth/session-cookie.js';
import type { MembershipService } from '../modules/memberships/service.js';
import type { OrganizationService } from '../modules/organizations/service.js';
import type { PropertyService } from '../modules/properties/service.js';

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
  properties?: PropertyService;
  assets?: AssetService;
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

  // Before any route: a request that names its own tenant is refused rather than
  // handled with the field ignored (Global Constraint 4, `400 TENANT_IN_BODY`).
  router.use(rejectTenantInBody);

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

  const { auth, organizations, memberships, properties, assets, sessionCookie } = dependencies;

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

  /**
   * Everything scoped to one organization: properties, buildings, units, and the
   * people linked to a unit.
   *
   * Mounted **after** `/organizations` and `/organizations/:organizationId/members`
   * for a routing reason, not a stylistic one: this prefix matches any second
   * segment, so mounting it first would swallow `GET /organizations/search` (as
   * an organization whose id is the word "search") and answer 400 instead of
   * searching the public directory.
   */
  router.use(
    '/organizations/:organizationId',
    properties !== undefined && memberships !== undefined && sessionCookie !== undefined
      ? createPropertiesRouter(properties, { cookie: sessionCookie, members: memberships })
      : unconfiguredModule('properties'),
  );

  /**
   * Assets share the organization prefix with the property router above, so this
   * one is mounted **only when configured**. An "unconfigured" handler here would
   * sit in front of every unmatched organization path — including the 404 a typo
   * deserves — and answer it with a 500 instead.
   */
  if (assets !== undefined && memberships !== undefined && sessionCookie !== undefined) {
    router.use(
      '/organizations/:organizationId',
      createAssetsRouter(assets, { cookie: sessionCookie, members: memberships }),
    );
  }

  return router;
}

function unconfiguredModule(name: string): RequestHandler {
  return (_req, _res, next) => {
    next(
      new AppError('INTERNAL_ERROR', 500, `The ${name} module is not configured on this server.`),
    );
  };
}
