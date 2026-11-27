import { AppError } from '@fixflow/shared';
import { Router, type RequestHandler } from 'express';

import { createAuthRouter } from '../modules/auth/routes.js';

import type { AuthService } from '../modules/auth/service.js';
import type { SessionCookie } from '../modules/auth/session-cookie.js';

/**
 * Services the API needs, injected at the composition root.
 *
 * Modules take their dependencies explicitly rather than reaching for a
 * singleton, which is what lets the integration tests build the same router with
 * a database in a container and a recording email queue.
 *
 * `auth` is optional only because most tests exercise transport and probe
 * behaviour without an auth stack. When it is missing the routes answer 500
 * `INTERNAL_ERROR` instead of 404 — a deployment that forgot to wire the module
 * should say so loudly, not look like a typo in the URL.
 */
export interface ApiDependencies {
  auth?: AuthService;
  /** Required alongside `auth`: the auth routes set and clear the session cookie. */
  sessionCookie?: SessionCookie;
}

/**
 * The versioned API router.
 *
 * Module routers (auth, properties, requests, work orders, …) are mounted here
 * as each one lands. Keeping a real mounted router from the start means the
 * prefix, the 404 boundary, and the OpenAPI base path all stay consistent.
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

  if (dependencies.auth !== undefined && dependencies.sessionCookie !== undefined) {
    router.use('/auth', createAuthRouter(dependencies.auth, { cookie: dependencies.sessionCookie }));
  } else {
    router.use('/auth', unconfiguredModule('auth'));
  }

  return router;
}

function unconfiguredModule(name: string): RequestHandler {
  return (_req, _res, next) => {
    next(
      new AppError(
        'INTERNAL_ERROR',
        500,
        `The ${name} module is not configured on this server.`,
      ),
    );
  };
}
