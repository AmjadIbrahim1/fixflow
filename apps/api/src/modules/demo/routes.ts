import { Router } from 'express';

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
   * Starts a sandbox and returns its one-time login.
   *
   * `no-store` is not decoration: the body contains a password, and a proxy or a
   * browser cache holding it would hand the workspace to the next person on the
   * machine.
   */
  router.post('/sandbox', async (req, res) => {
    // The address is the only identity available. Behind a proxy it is the real
    // client's because `TRUST_PROXY_HOPS` tells Express how many hops to believe.
    const sandbox = await service.create(req.ip ?? 'unknown');

    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ sandbox });
  });

  return router;
}
