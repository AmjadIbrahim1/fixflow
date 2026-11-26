import { z } from 'zod';

/**
 * Runtime configuration.
 *
 * Parsing happens once, at process start, and fails fast with a readable list
 * of every problem. Nothing else in the app touches `process.env` directly:
 * a typo becomes a startup error instead of a runtime surprise in a request.
 */

const postgresUrl = z
  .string()
  .min(1)
  .refine((value) => value.startsWith('postgresql://') || value.startsWith('postgres://'), {
    message: 'must be a postgresql:// connection string',
  });

const redisUrl = z
  .string()
  .min(1)
  .refine((value) => value.startsWith('redis://') || value.startsWith('rediss://'), {
    message: 'must be a redis:// or rediss:// connection string',
  });

/** Accepts `true`/`1`/`yes` and `false`/`0`/`no` as well as real booleans. */
const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  });

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value === '' ? undefined : value));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    DATABASE_URL: postgresUrl,
    DATABASE_URL_APP: postgresUrl,
    REDIS_URL: redisUrl,

    SESSION_SECRET: z.string().min(32, 'must be at least 32 characters'),
    SESSION_COOKIE_NAME: z.string().min(1).default('ff_session'),
    SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(604_800),

    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    API_PUBLIC_URL: z.string().url().default('http://127.0.0.1:4000'),
    WEB_PUBLIC_URL: z.string().url().default('http://127.0.0.1:5173'),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0),
      ),

    MAIL_DRIVER: z.enum(['smtp', 'resend']).default('smtp'),
    MAIL_FROM: z.string().default('FixFlow <no-reply@fixflow.local>'),
    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().positive().default(1025),
    SMTP_USER: optionalString,
    SMTP_PASSWORD: optionalString,
    RESEND_API_KEY: optionalString,

    STORAGE_DRIVER: z.enum(['local', 'r2']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('./uploads'),
    R2_ACCOUNT_ID: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_BUCKET: optionalString,
    R2_PUBLIC_BASE_URL: optionalString,

    SENTRY_DSN: optionalString.refine(
      (value) => value === undefined || /^https?:\/\/.+@.+/.test(value),
      { message: 'must look like https://<key>@<host>/<project>' },
    ),
    SENTRY_ENVIRONMENT: z.string().default('development'),
    SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),

    DEMO_MODE: booleanish.default(false),
  });
// Deliberately not `.strict()`: `process.env` carries many unrelated variables
// (PATH, HOME, CI flags). Unknown keys are stripped, so `env` only ever exposes
// what the application declared. Request bodies are strict — see contracts.

export type Env = z.infer<typeof envSchema>;

/** Formats every Zod issue into one line, so startup failures are actionable. */
function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
}

/**
 * Parses and validates an environment object.
 *
 * Takes the source explicitly so tests never depend on the ambient process
 * environment, and so callers can pass a fixture.
 */
export function loadEnv(source: NodeJS.ProcessEnv | Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(source);

  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${formatIssues(parsed.error)}`);
  }

  return parsed.data;
}
