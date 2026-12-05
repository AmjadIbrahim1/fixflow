import { scrubCredentials } from '@fixflow/shared';
import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

/**
 * Levels pino accepts. `silent` is included because tests and probe endpoints
 * legitimately need full suppression; it is not a real severity.
 */
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

/**
 * Paths whose values must never reach a log sink.
 *
 * Cookies and Authorization headers carry live credentials; the rest are the
 * field names used across auth and integration code. Keeping this list in one
 * place means a new module cannot accidentally log a secret by using the
 * obvious field name.
 */
const REDACTED_PATHS = [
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

/**
 * Scrubs credential-shaped substrings out of free text.
 *
 * Field-name redaction cannot help when a secret is embedded inside a *value* —
 * an error message like `connect failed: postgres://user:pw@host/db` or a stack
 * trace captured from such a throw. It runs over `err.message` and `err.stack`
 * so those shapes are removed wherever they appear.
 *
 * The patterns live in `@fixflow/shared` because the error reporter needs the
 * same ones (P13-T5): a log line and a Sentry event must not disagree about what
 * a credential looks like. The telemetry scrubber adds e-mail and URL-query
 * redaction on top; logs keep both, because a log line is read to debug with.
 *
 * It cannot recognise an arbitrary secret with no recognisable shape (a bare
 * password inside prose). The durable rule stays: never build an error message
 * or log line from a secret value in the first place.
 */
export { scrubCredentials };

/** Error serializer that keeps debugging value while scrubbing credentials. */
function errorSerializer(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { value: typeof error === 'string' ? scrubCredentials(error) : error };
  }

  return {
    type: error.name,
    message: scrubCredentials(error.message),
    ...(error.stack ? { stack: scrubCredentials(error.stack) } : {}),
    ...('code' in error ? { code: (error as { code?: unknown }).code } : {}),
  };
}

export interface CreateLoggerOptions {
  level?: LogLevel;
  /** Where to write. Defaults to stdout; tests pass a capture stream. */
  destination?: DestinationStream;
  /** Discard everything. Used by tests that assert on behaviour, not logs. */
  silent?: boolean;
}

/**
 * Builds the application logger.
 *
 * Every log line is JSON so a collector can index fields, and every known
 * secret-bearing path is redacted before serialisation.
 */
export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const { level = 'info', destination, silent = false } = options;

  const config: LoggerOptions = {
    level: silent ? 'silent' : level,
    redact: { paths: REDACTED_PATHS, censor: '[Redacted]' },
    base: null, // no pid/hostname noise; the platform adds those
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: { err: errorSerializer, error: errorSerializer },
  };

  return destination ? pino(config, destination) : pino(config);
}
