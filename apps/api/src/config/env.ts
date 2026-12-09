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
const booleanish = z.union([z.boolean(), z.string()]).transform((value) => {
  if (typeof value === 'boolean') return value;
  return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
});

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value === '' ? undefined : value));

/**
 * Values that ship in `.env.example` and must never reach a running process.
 *
 * `SESSION_SECRET` signs the session cookie and the signed storage URLs. A
 * deployment that boots with the template value is running with a secret published
 * in the repository — every session it creates can be forged by anyone who has read
 * the file. Length checks cannot catch that, so the known placeholders are named.
 */
const PLACEHOLDER_SECRETS = new Set([
  'replace-me-with-a-long-random-value',
  'replace-with-a-long-random-value',
  'replace-me',
  'changeme',
  'change-me',
  'secret',
  'development-secret',
  'test-session-secret-at-least-32-characters',
]);

const sessionSecret = z
  .string()
  .min(32, 'must be at least 32 characters')
  .refine(
    (value) => !PLACEHOLDER_SECRETS.has(value.trim().toLowerCase()),
    'is a published placeholder; generate one with `openssl rand -base64 32`',
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    DATABASE_URL: postgresUrl,
    DATABASE_URL_APP: postgresUrl,
    REDIS_URL: redisUrl,

    SESSION_SECRET: sessionSecret,
    SESSION_COOKIE_NAME: z.string().min(1).default('ff_session'),
    SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(604_800),

    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    API_PUBLIC_URL: z.string().url().default('http://127.0.0.1:4000'),
    WEB_PUBLIC_URL: z.string().url().default('http://127.0.0.1:5173'),
    /**
     * Reverse proxies in front of the API.
     *
     * `0` is "trust nobody" and is the default on purpose. `trust proxy: true`
     * (which this used to set) makes Express believe any `X-Forwarded-For` header,
     * and the login limiter keys on `req.ip` — so a client could invent an address
     * per attempt and never meet the limit. Behind a real proxy, set the hop count.
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    /**
     * How long the email side of a notification waits (edge Q76).
     *
     * In-app rows are immediate; the email is batched so five changes in a minute do
     * not become five messages. Configurable because "how long is a burst" is an
     * operations answer, and a test needs a window it can wait for.
     */
    NOTIFICATION_BATCH_WINDOW_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(3_600_000)
      .default(300_000),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0),
      ),

    // Mail transport configuration is the worker's (`apps/worker/src/main.ts`).
    // The API only enqueues jobs: it has no SMTP client and holds no provider key.

    STORAGE_DRIVER: z.enum(['local', 'r2']).default('local'),
    /**
     * Both drivers exist as of P13-T4. `r2` is accepted only when its four
     * credentials are present: the object below refuses a half-configured bucket
     * rather than falling back to a disk that disappears on the next deploy.
     */
    STORAGE_LOCAL_DIR: z.string().default('./uploads'),
    /**
     * The Chromium-family binary behind PDF reports (P9-T4).
     *
     * Empty means "search the places each platform installs one". A development
     * machine with Chrome or Edge needs no configuration at all; a container that
     * installs Chromium at a known path says so, and that is what makes the image
     * reproducible instead of dependent on a search order.
     */
    PDF_BROWSER_PATH: optionalString,
    /**
     * Pages rendered at once.
     *
     * Each open page is a renderer process and a report is a page of A4, so this is a
     * memory bound rather than a throughput dial: two is enough to keep a report
     * responsive without letting five concurrent clicks start five browsers' worth of
     * work on a small container.
     */
    PDF_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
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
    /**
     * The release an error event is attributed to (P13-T5).
     *
     * The tag is what turns "the API is throwing" into "0.2.1 introduced it": a
     * regressed release is filtered by this value rather than by timestamp. It
     * is not derived from `package.json` because the deployed build is an image
     * whose version the release pipeline knows and the source tree does not.
     */
    RELEASE_VERSION: optionalString,
    /**
     * The backlog at which `/health/queues` reports `backlogged` and answers 503
     * (edge Q100 / P13-T5).
     *
     * Five hundred waiting jobs is roughly two minutes of mail at a normal pace
     * and far more than a Yahoo outage produces, so it is a "the worker is not
     * consuming" signal rather than "a burst happened". It is configurable
     * because the right number depends on the deployment's traffic, not on this
     * file.
     */
    QUEUE_BACKLOG_ALERT_THRESHOLD: z.coerce.number().int().min(1).default(500),

    DEMO_MODE: booleanish.default(false),
    /**
     * Requests one sandbox tenant may create (P13-T6 / edge Q100).
     *
     * Applied only while `DEMO_MODE` is on: a real deployment has no quota, and
     * the check would be one extra count per request for no benefit.
     */
    SANDBOX_REQUEST_QUOTA: z.coerce.number().int().min(1).max(1_000).default(25),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER !== 'r2') return;

    for (const key of [
      'R2_ACCOUNT_ID',
      'R2_ACCESS_KEY_ID',
      'R2_SECRET_ACCESS_KEY',
      'R2_BUCKET',
    ] as const) {
      if (env[key] === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: 'is required when STORAGE_DRIVER=r2',
        });
      }
    }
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
