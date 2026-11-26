import { Router } from 'express';

/**
 * The versioned API router.
 *
 * Module routers (auth, properties, requests, work orders, …) are mounted here
 * as each one lands. Keeping a real mounted router from the start means the
 * prefix, the 404 boundary, and the OpenAPI base path all stay consistent.
 */
export function createApiRouter(): Router {
  const router = Router();

  /**
   * Echoes the parsed JSON body back.
   *
   * Exists so transport-level behaviour (body limits, malformed JSON, content
   * type handling) can be exercised end to end before the first business
   * module lands. It reads nothing and stores nothing.
   */
  router.post('/echo', (req, res) => {
    res.status(200).json({ received: req.body ?? null });
  });

  return router;
}
