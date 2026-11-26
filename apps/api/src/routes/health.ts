import { Router } from 'express';

/** A named dependency probe. Resolves when healthy, rejects when not. */
export type ReadinessCheck = () => Promise<unknown>;

export type ReadinessChecks = Record<string, ReadinessCheck>;

/**
 * Health endpoints.
 *
 * `/live` answers "is this process running" and must never touch a dependency:
 * a liveness failure tells the platform to restart the process, which is
 * useless when the database is what is down.
 *
 * `/ready` answers "can this process serve traffic". Every check runs, so an
 * operator sees the full picture rather than only the first failure. The
 * response deliberately reports `failed` with no detail: a probe endpoint is
 * reachable without authentication, and failure text often contains a
 * connection string.
 */
export function createHealthRouter(checks: ReadinessChecks): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  router.get('/ready', async (_req, res) => {
    const names = Object.keys(checks);

    const results = await Promise.all(
      names.map(async (name) => {
        const check = checks[name];
        if (!check) return [name, 'failed'] as const;
        try {
          await check();
          return [name, 'ok'] as const;
        } catch {
          return [name, 'failed'] as const;
        }
      }),
    );

    const report: Record<string, 'ok' | 'failed'> = Object.fromEntries(results);
    const healthy = results.every(([, status]) => status === 'ok');

    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'unavailable',
      checks: report,
    });
  });

  return router;
}
