import { createLogger, type LogLevel } from '../lib/logger.js';
import { REQUEST_ID_HEADER, resolveRequestId } from '../lib/request-id.js';

import type { Request, RequestHandler } from 'express';
import type { Logger } from 'pino';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Correlation id for this request: in logs, responses, and error bodies. */
      requestId: string;
      /** Child logger carrying `requestId`, so call sites never repeat it. */
      log: Logger;
    }
  }
}

export interface RequestContextOptions {
  level?: LogLevel;
  /** Discard log output. Set by tests asserting on HTTP behaviour only. */
  silent?: boolean;
}

/**
 * Attaches a correlation id and a request-scoped logger.
 *
 * The id is set first, then echoed on the response *before* any handler runs,
 * so a request that crashes still returns a usable id to the client and the
 * id appears in the failure log.
 */
export function requestContext(options: RequestContextOptions = {}): RequestHandler {
  const baseLogger = createLogger({
    ...(options.level ? { level: options.level } : {}),
    ...(options.silent ? { silent: options.silent } : {}),
  });

  return (req: Request, res, next) => {
    const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);

    req.requestId = requestId;
    req.log = baseLogger.child({ requestId });
    res.setHeader(REQUEST_ID_HEADER, requestId);

    next();
  };
}

export default requestContext;
