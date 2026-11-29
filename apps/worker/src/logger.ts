import pino from 'pino';

/**
 * Structured logging for the worker (P8-T1).
 *
 * Same shape as the API's `log(message, detail)` so the code reads the same in
 * both processes, but emitted as JSON: a worker's output is read by whatever
 * collects container logs, and a job failure is only correlatable if its `jobId`
 * is a field rather than a substring of a sentence.
 */
export type LogFn = (message: string, detail?: Record<string, unknown>) => void;

export interface Logger {
  log: LogFn;
  /** Flushes the buffer. Called on shutdown, after the workers have drained. */
  close: () => Promise<void>;
}

export interface CreateLoggerOptions {
  level: string;
  /** Extra fields stamped on every line. */
  base?: Record<string, string>;
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const logger = pino({
    level: options.level,
    base: options.base ?? { service: 'fixflow-worker' },
    // A cookie or an Authorization header in a log line is a credential leak that
    // outlives the buffer it was written to.
    redact: {
      paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.token'],
      censor: '[redacted]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });

  return {
    log: (message, detail) => {
      if (detail === undefined) {
        logger.info(message);
        return;
      }
      logger.info(detail, message);
    },
    close: async () => {
      // pino's flush is synchronous for the default destination, but awaiting it
      // keeps this honest if the destination ever becomes async.
      await new Promise<void>((resolve) => {
        logger.flush(() => {
          resolve();
        });
      });
    },
  };
}
