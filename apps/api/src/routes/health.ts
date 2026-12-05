import { Router } from 'express';

import type { QueueBacklogReport } from '../lib/queue-depth.js';

/** A named dependency probe. Resolves when healthy, rejects when not. */
type ReadinessCheck = () => Promise<unknown>;

export type ReadinessChecks = Record<string, ReadinessCheck>;

/**
 * The backlog probe behind `/health/queues` (P13-T5).
 *
 * It is injected rather than imported so the route is testable without Redis,
 * and optional so a test app that mounts the health router gets no queue route
 * at all.
 */
export interface QueueBacklogProbe {
  read: () => Promise<QueueBacklogReport>;
}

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
 *
 * `/queues` answers "is the work being consumed", which is the one failure mode
 * neither of the other two can see: every dependency is healthy, every request
 * succeeds, and the mail queue grows because the worker died. It reports queue
 * names and counts only — never a payload — and answers `503` when the backlog
 * exceeds its threshold, so an uptime monitor needs no parsing.
 */
export function createHealthRouter(
  checks: ReadinessChecks,
  backlog?: QueueBacklogProbe | undefined,
): Router {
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

  if (backlog !== undefined) {
    router.get('/queues', async (_req, res) => {
      try {
        const report = await backlog.read();
        res.status(report.status === 'ok' ? 200 : 503).json(report);
      } catch {
        // The probe failed rather than the queues: still a 503, still a body the
        // monitor can read, and no internal message in it for the same reason
        // `/ready` hides its detail.
        res.status(503).json({ status: 'unavailable', totalBacklog: null, queues: {} });
      }
    });
  }

  return router;
}
