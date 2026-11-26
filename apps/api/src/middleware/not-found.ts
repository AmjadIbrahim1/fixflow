import { AppError } from '@fixflow/shared';

import type { RequestHandler } from 'express';

/**
 * Terminal 404 for unmatched routes.
 *
 * Registered after every real route so it only runs when nothing matched. It
 * throws rather than responding directly so the error handler owns the response
 * shape — one place formats errors, always.
 */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(
    AppError.fromCode('NOT_FOUND', `Route ${req.method} ${req.originalUrl} does not exist`),
  );
};
