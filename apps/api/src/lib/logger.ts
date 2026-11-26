import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

/**
 * Paths whose values must never reach a log sink.
 *
 * Cookies and Authorization headers carry live credentials; the rest are the
 * field names used across auth and integration code. Keeping this list in one
 * place means a new module cannot accidentally log a secret by using the
 * obvious field name.
 */
export const REDACTED_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["set-cookie"]',
  'res.headers["set-cookie"]',
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'apiKey',
  'SESSION_SECRET',
  'RESEND_API_KEY',
  'R2_SECRET_ACCESS_KEY',
  // Pino redact paths are literal, so an explicit list of names is not enough:
  // the same field nested one level deeper (e.g. `body.refreshToken`) must be
  // covered too. `*.x` matches one level, `*.*.x` two.
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.apiKey',
  '*.*.password',
  '*.*.token',
  '*.*.accessToken',
  '*.*.refreshToken',
  '*.*.secret',
];

export interface CreateLoggerOptions {
  level?: LogLevel;
  /** Where to write. Defaults to stdout; tests pass a capture stream. */
  destination?: DestinationStream;
  /** Pretty-print in development. Never in production (structured only). */
  pretty?: boolean;
}

/**
 * Builds the application logger.
 *
 * Every log line is JSON so a collector can index fields, and every known
 * secret-bearing path is redacted before serialisation.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const { level = 'info', destination } = options;

  const config: LoggerOptions = {
    level,
    redact: { paths: REDACTED_PATHS, censor: '[Redacted]' },
    base: null, // no pid/hostname noise; the platform adds those
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  return destination ? pino(config, destination) : pino(config);
}
