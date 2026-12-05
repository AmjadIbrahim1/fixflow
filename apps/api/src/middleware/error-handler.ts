import { AppError, type ErrorCode, type ErrorDetail } from '@fixflow/shared';
import { ZodError } from 'zod';

import { isRetryableTransactionError } from '../lib/pg-errors.js';

import type { ErrorRequestHandler, Request } from 'express';

export interface ErrorHandlerOptions {
  nodeEnv: 'development' | 'test' | 'production';
  /**
   * Reports a genuine server fault to the error reporter (P13-T5).
   *
   * Only the two branches that produce a `5xx` the caller did not ask for reach
   * it: a validation failure, an abandoned transaction, or an oversized body are
   * a client's mistake and belong in the logs, not in an alert that pages
   * somebody at night. Absent means "telemetry disabled", which is the local
   * and test default.
   */
  reportError?: (error: unknown, context: FailureContext) => void;
}

/** What the reporter learns about a failed request. */
export interface FailureContext {
  requestId: string;
  method: string;
  /** The matched path, without the query string. */
  route: string;
  status: number;
}

/**
 * Converts a ZodError into the API's `ErrorDetail[]`.
 *
 * Path segments are joined with dots so a nested field (`unit.address.city`)
 * arrives at the client as one addressable path, matching the JSON body shape.
 */
function zodDetails(error: ZodError): ErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));
}

/**
 * Maps a parser/transport error's HTTP status onto the application's code.
 *
 * Body-parser, express.json, and compression throw errors carrying an HTTP
 * `status` rather than an `AppError` — a 2 MB payload against a 1 MB limit is
 * a `413` the client caused, not a server fault. Reporting it as a 500 would
 * hide the cause and page whoever is on call for nothing.
 */
const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_ERROR',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
};

function transportCode(error: unknown): AppError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const status = (error as { status?: unknown }).status;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  const candidate =
    typeof status === 'number' ? status : typeof statusCode === 'number' ? statusCode : undefined;

  if (candidate === undefined || candidate < 400 || candidate >= 500) return undefined;

  const code = STATUS_TO_CODE[candidate];
  if (!code) return undefined;

  const type = (error as { type?: unknown }).type;
  // `entity.too.large` is body-parser's marker for an oversized payload; it is a
  // more precise signal than the bare status.
  if (type === 'entity.too.large') {
    return AppError.fromCode('PAYLOAD_TOO_LARGE', 'Request body is too large');
  }

  return AppError.fromCode(code, (error as Error).message || 'Request could not be processed');
}

/**
 * The single exit point for every failure.
 *
 * Contract:
 * - `AppError` keeps its status and code (it was deliberate).
 * - `ZodError` becomes `400 VALIDATION_ERROR` with per-field details.
 * - Transport errors with a 4xx status (oversized body, malformed JSON) keep
 *   their status and gain a stable code.
 * - Anything else becomes `500 INTERNAL_ERROR`; the message is only echoed in
 *   development, because an unexpected error often carries sensitive context
 *   (connection strings, query fragments) that must not reach a client.
 *
 * The `requestId` is always included so a user can quote it in a bug report and
 * it can be found in the logs.
 */
export function errorHandler(options: ErrorHandlerOptions): ErrorRequestHandler {
  const { nodeEnv, reportError } = options;
  const isProduction = nodeEnv === 'production';

  /**
   * One call site for the reporter, so the tags are identical no matter which
   * branch produced the fault. `route` is `req.path`: it has no query string and
   * no ids that are not already in the log line.
   */
  const report = (error: unknown, req: Request, status: number): void => {
    if (reportError === undefined) return;
    reportError(error, {
      requestId: req.requestId,
      method: req.method,
      route: req.path,
      status,
    });
  };

  return (error, req, res, next) => {
    if (res.headersSent) {
      // The response already started; Express must close the connection.
      next(error);
      return;
    }

    const requestId = req.requestId;

    if (error instanceof AppError) {
      // A 4xx is a client mistake on a known path — log the fact, not a stack.
      // A 5xx AppError is deliberate but still server-side, so keep the error.
      if (error.status >= 500) {
        req.log?.error({ err: error }, 'handled application error');
        report(error, req, error.status);
      } else {
        req.log?.info(
          { code: error.code, status: error.status, message: error.message },
          'request rejected',
        );
      }
      // Deliberate errors may require a response header (`Retry-After` on 429).
      // Set before the body so a header can never be lost to an early return.
      if (error.headers !== undefined) {
        for (const [name, value] of Object.entries(error.headers)) {
          res.setHeader(name, value);
        }
      }
      res.status(error.status).json(error.toJSON(requestId));
      return;
    }

    if (error instanceof ZodError) {
      const details = zodDetails(error);
      req.log?.info({ details }, 'request validation failed');
      res
        .status(400)
        .json(AppError.fromCode('VALIDATION_ERROR', 'Invalid request', details).toJSON(requestId));
      return;
    }

    const transport = transportCode(error);
    if (transport) {
      req.log?.info({ err: error }, 'request rejected by transport layer');
      res.status(transport.status).json(transport.toJSON(requestId));
      return;
    }

    // A serialization failure or deadlock is PostgreSQL ordering two writers, not
    // a server fault: the transaction rolled back and the caller may retry. The
    // stable 409 keeps a client from treating a normal race as a crash (Q102).
    if (isRetryableTransactionError(error)) {
      req.log?.warn({ err: error }, 'transaction aborted by a concurrent writer');
      const conflict = AppError.fromCode(
        'CONFLICT',
        'The request conflicted with another change. Retry it.',
        undefined,
        { 'Retry-After': '1' },
      );
      if (conflict.headers !== undefined) {
        for (const [name, value] of Object.entries(conflict.headers)) {
          res.setHeader(name, value);
        }
      }
      res.status(conflict.status).json(conflict.toJSON(requestId));
      return;
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    req.log?.error({ err: error }, 'unhandled error');
    report(error, req, 500);

    const internal = AppError.fromCode(
      'INTERNAL_ERROR',
      isProduction ? 'An unexpected error occurred' : message,
    );
    res.status(internal.status).json(internal.toJSON(requestId));
  };
}
