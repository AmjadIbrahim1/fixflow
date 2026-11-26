import { AppError } from '@fixflow/shared';
import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from 'express';


export interface AppOptions {
  /** Trust proxy headers (required behind a reverse proxy / load balancer). */
  trustProxy?: boolean;
}

/**
 * Builds the Express application.
 *
 * Kept free of side effects — listening, signal handling, and DB connections
 * live in `server.ts` so tests can mount the app directly under supertest.
 * Middleware order matters: security/meta routes come first, the error handler
 * is registered last.
 */
export function createApp(options: AppOptions = {}): Express {
  const app = express();

  app.disable('x-powered-by');
  if (options.trustProxy) {
    app.set('trust proxy', 1);
  }

  app.use(express.json({ limit: '1mb' }));

  // Liveness: answers without touching any dependency.
  app.get('/health/live', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(
    AppError.fromCode('NOT_FOUND', `Route ${req.method} ${req.originalUrl} does not exist`),
  );
};

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.status).json(error.toJSON());
    return;
  }

  const message = error instanceof Error ? error.message : 'Unknown error';
  const internal = AppError.fromCode('INTERNAL_ERROR', message);
  res.status(internal.status).json(internal.toJSON());
};
