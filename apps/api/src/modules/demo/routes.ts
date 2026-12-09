import { Router } from 'express';

import { limiterAddress } from '../../lib/limiter-address.js';

import type { SandboxCredentials } from '@fixflow/db/sandbox';

/**
 * The public demo surface (P13-T6 / edge Q99).
 *
 * One route, mounted without a session guard because a visitor has no account
 * yet — that is the point of the sandbox. What protects it is the service: the
 * mode flag, the per-address limiter, and a tenant that expires whether anybody
 * asks it to or not.
 */
export interface SandboxPort {
  readonly isEnabled: boolean;
  create(attemptKey: string): Promise<SandboxCredentials>;
}

export function createDemoRouter(service: SandboxPort): Router {
  const router = Router();

  /**
   * Says whether this deployment is a demo (P13-T12).
   *
   * The register screen needs that answer *before* anybody submits, because the
   * note it shows ("you can create an account without confirming an address") is
   * only true while the mode is on. The route exists only when the demo router is
   * mounted, so a production deployment answers `404` and the screen shows the
   * ordinary copy instead of a promise it cannot keep.
   */
  router.get('/status', (_req, res) => {
    res.status(200).json({ demoMode: service.isEnabled });
  });

  /**
   * Starts a sandbox and returns its one-time login.
   *
   * `no-store` is not decoration: the body contains a password, and a proxy or a
   * browser cache holding it would hand the workspace to the next person on the
   * machine.
   */
  router.post('/sandbox', async (req, res) => {
    /**
     * The sandbox budget is keyed on the socket peer, not `req.ip`.
     *
     * `req.ip` follows `X-Forwarded-For` once `TRUST_PROXY_HOPS` is set, so a
     * caller reaching the API directly could invent a fresh address — and a fresh
     * three-sandbox budget — per request. The scan did exactly that and got six
     * tenants from a limit of three. The socket address cannot be chosen by the
     * caller; behind a single proxy every client shares it, which makes the budget
     * conservative rather than bypassable.
     */
    const sandbox = await service.create(limiterAddress(req));

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ sandbox });
  });

  return router;
}
