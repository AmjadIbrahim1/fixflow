import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Adapts an async route handler into an Express handler.
 *
 * Express 4 does not observe returned promises, so an `await` that rejects
 * inside a handler produces an unhandled rejection and the request hangs until
 * the client times out — the error handler never sees it. Wrapping every async
 * route is not optional here: a single missed one turns a 500 into a hang, which
 * is much harder to notice in production because no error is logged.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}
