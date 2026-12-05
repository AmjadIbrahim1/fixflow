/**
 * Telemetry scrubbing (P13-T5).
 *
 * An error report is a copy of production data leaving the process, and the
 * three apps all report through the same SDK. The scrubbing therefore lives
 * here — one implementation, three callers — rather than in each app, where the
 * first one to drift would be the one that leaked.
 *
 * Two levels exist on purpose:
 *
 * - `scrubCredentials` removes secrets from free text. It is what the log
 *   serializer uses, and it keeps everything else intact, because a log line
 *   exists to be debugged with.
 * - `scrubText` additionally redacts e-mail addresses and URL query strings.
 *   A Sentry event is retained, searchable, and readable by anyone with project
 *   access, so the bar for what it may contain is higher than a log line's.
 *
 * The rules are deliberately conservative: a redacted e-mail is worth less than
 * a leaked password, and a signed attachment URL in a third-party system is a
 * working link to a resident's photo.
 */

/**
 * Free-text credential shapes.
 *
 * Field-name redaction cannot help when a secret is embedded inside a *value* —
 * an error message like `connect failed: postgres://user:pw@host/db`, or a stack
 * trace captured from such a throw.
 */
const CREDENTIAL_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // scheme://user:password@host  →  scheme://[Redacted]@host
  // The user part may be empty (`redis://:pw@host`), which is what Redis URLs
  // look like when no username is set.
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]*:[^\s@/]+@/gi, '$1[Redacted]@'],
  // Bearer <token> / Basic <token>
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [Redacted]'],
  // key=value / key: value for credential-ish keys
  [/\b(password|passwd|secret|token|api[_-]?key|authorization)\s*[=:]\s*\S+/gi, '$1=[Redacted]'],
];

/** Any scheme-qualified URL, up to whitespace or a delimiter that ends it. */
const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`,]+/gi;

/**
 * Anything shaped like an e-mail address.
 *
 * Not anchored on a TLD list: the point is to catch addresses, and a false
 * positive costs one unreadable word in a stack trace.
 */
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/**
 * Field names whose values are credentials or personal data.
 *
 * Applied to every object a report carries, at every depth, because the same
 * value appears under different names in different payloads (`email`,
 * `recipientEmail`, `to`), and a job payload is appended as an extra verbatim.
 */
const SENSITIVE_KEY =
  /(pass(word|wd|phrase)?|secret|token|authorization|cookie|api[-_]?key|session[-_]?id|e-?mail|phone|recipient|^to$)/i;

/** How deep an auxiliary object is walked before it is truncated. */
const MAX_DEPTH = 6;

/** How many array entries are kept; a report is not a data export. */
const MAX_ARRAY_ENTRIES = 100;

/** What a redacted value is replaced with. */
const REDACTED = '[Redacted]';

/** What a redacted e-mail address is replaced with. */
const REDACTED_EMAIL = '[email]';

/**
 * Removes the query string and fragment from a URL.
 *
 * Every signed link in this product carries its authorisation in the query
 * string (`sig`, `expires`, and R2's `X-Amz-*`), so an event that records a URL
 * records a live credential unless the query is dropped. The path is kept: it is
 * what makes the breadcrumb identifiable.
 */
function sanitizeUrl(value: string): string {
  return scrubCredentials(value.split('#')[0]?.split('?')[0] ?? '');
}

/**
 * Scrubs credential-shaped substrings out of free text.
 *
 * It cannot recognise an arbitrary secret with no recognisable shape (a bare
 * password inside prose). The durable rule stays: never build an error message
 * or log line from a secret value in the first place.
 */
export function scrubCredentials(text: string): string {
  return CREDENTIAL_PATTERNS.reduce(
    (accumulated, [pattern, replacement]) => accumulated.replace(pattern, replacement),
    text,
  );
}

/**
 * Scrubs everything that may not leave the process inside a telemetry string.
 *
 * URLs lose their query, e-mail addresses become `[email]`, credentials are
 * removed. Used for exception values, breadcrumb messages, tags, and extras.
 */
export function scrubText(text: string): string {
  return scrubCredentials(text.replace(URL_PATTERN, (match) => sanitizeUrl(match))).replace(
    EMAIL_PATTERN,
    REDACTED_EMAIL,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively scrubs an arbitrary JSON-ish value.
 *
 * Arrays are capped and objects are walked to a fixed depth: the SDK will
 * serialise whatever it is handed, so an unbounded job payload would otherwise
 * become an unbounded report.
 */
function scrubValue(value: unknown, depth: number): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[Truncated]';

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ENTRIES).map((entry) => scrubValue(entry, depth + 1));
  }

  const clean: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    clean[key] = SENSITIVE_KEY.test(key) ? REDACTED : scrubValue(entry, depth + 1);
  }
  return clean;
}

/**
 * The HTTP half of an event.
 *
 * Headers and cookies are dropped wholesale rather than filtered by name: the
 * request's headers are the client's, a new `x-*` credential header is invented
 * every year, and none of them helps diagnose the error. The body is dropped for
 * the same reason — a login failure's body is a password.
 */
function scrubRequest(request: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(request)) {
    if (key === 'url') {
      // `scrubText` rather than `sanitizeUrl`: a path can name a person too
      // (`/files/sara@example.com/photo.png`), and the query strip is included.
      clean['url'] = typeof value === 'string' ? scrubText(value) : value;
      continue;
    }

    if (
      key === 'headers' ||
      key === 'cookies' ||
      key === 'data' ||
      key === 'query_string' ||
      key === 'queryString'
    ) {
      continue;
    }

    clean[key] = scrubValue(value, 1);
  }

  return clean;
}

/**
 * The exception half of an event: the message, and the stack with its captured
 * variable values and source context lines.
 */
function scrubException(exception: Record<string, unknown>): Record<string, unknown> {
  const values = Array.isArray(exception['values']) ? exception['values'] : [];

  return {
    ...exception,
    values: values.map((entry) => {
      if (!isRecord(entry)) return scrubValue(entry, 1);

      const copy: Record<string, unknown> = { ...entry };
      if (typeof copy['value'] === 'string') copy['value'] = scrubText(copy['value']);
      if (typeof copy['type'] === 'string') copy['type'] = scrubText(copy['type']);
      if (copy['stacktrace'] !== undefined) copy['stacktrace'] = scrubValue(copy['stacktrace'], 1);
      return copy;
    }),
  };
}

/** The breadcrumb trail, whose `data` carries request URLs and console arguments. */
function scrubBreadcrumbs(breadcrumbs: unknown): unknown {
  if (!Array.isArray(breadcrumbs)) return scrubValue(breadcrumbs, 1);

  return breadcrumbs.slice(0, MAX_ARRAY_ENTRIES).map((crumb) => {
    if (!isRecord(crumb)) return scrubValue(crumb, 1);

    const copy: Record<string, unknown> = { ...crumb };
    if (typeof copy['message'] === 'string') copy['message'] = scrubText(copy['message']);
    if (copy['data'] !== undefined) copy['data'] = scrubValue(copy['data'], 1);
    return copy;
  });
}

/**
 * Tags are searchable dimensions, so a tag that names a person is worse than a
 * tag that is missing.
 */
function scrubTags(tags: unknown): unknown {
  if (!isRecord(tags)) return scrubValue(tags, 1);

  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(tags)) {
    if (SENSITIVE_KEY.test(key)) continue;
    clean[key] = typeof value === 'string' ? scrubText(value) : scrubValue(value, 1);
  }
  return clean;
}

/**
 * The shape this function needs from a Sentry event.
 *
 * Deliberately structural and permissive rather than importing the SDK's `Event`
 * type: `@fixflow/shared` is imported by the browser bundle, and a telemetry
 * type in the shared package would drag an SDK dependency into it. Every SDK
 * event satisfies this, which is what lets each app use it as its `beforeSend`.
 */
export interface SentryEventLike {
  user?: unknown;
  message?: unknown;
  request?: unknown;
  exception?: unknown;
  breadcrumbs?: unknown;
  extra?: unknown;
  contexts?: unknown;
  tags?: unknown;
}

/**
 * Returns the event that may be sent: no user, no request body, no headers, no
 * cookies, no e-mail, no signed URL query, no credential under a known key.
 *
 * Written for `beforeSend`, so it is pure and returns a new top-level object;
 * fields it does not know about are passed through because the SDK's envelope
 * metadata (`event_id`, `sdk`, `timestamp`) is not PII and losing it would break
 * the event.
 */
export function scrubSentryEvent<T extends SentryEventLike>(event: T): T {
  // Copied key by key rather than spread: `SentryEventLike` is an interface, and
  // TypeScript does not give an interface an implicit index signature, so a
  // spread into `Record<string, unknown>` would not typecheck.
  const scrubbed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event)) scrubbed[key] = value;

  // The user object is the SDK's own PII shortcut (`{ id, email, ip_address }`);
  // this product has no use for it, and `sendDefaultPii: false` still sends what
  // `setUser` was explicitly given.
  delete scrubbed['user'];

  if (typeof scrubbed['message'] === 'string') {
    scrubbed['message'] = scrubText(scrubbed['message']);
  } else if (scrubbed['message'] !== undefined) {
    scrubbed['message'] = scrubValue(scrubbed['message'], 1);
  }

  if (isRecord(scrubbed['request'])) scrubbed['request'] = scrubRequest(scrubbed['request']);
  if (isRecord(scrubbed['exception']))
    scrubbed['exception'] = scrubException(scrubbed['exception']);
  if (scrubbed['breadcrumbs'] !== undefined) {
    scrubbed['breadcrumbs'] = scrubBreadcrumbs(scrubbed['breadcrumbs']);
  }
  if (scrubbed['extra'] !== undefined) scrubbed['extra'] = scrubValue(scrubbed['extra'], 1);
  if (scrubbed['contexts'] !== undefined)
    scrubbed['contexts'] = scrubValue(scrubbed['contexts'], 1);
  if (scrubbed['tags'] !== undefined) scrubbed['tags'] = scrubTags(scrubbed['tags']);

  return scrubbed as T;
}
