import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Request ids arrive from browsers, proxies, or mobile clients, so they are
 * untrusted input: they are echoed into response headers and every log line.
 * The pattern keeps them log-safe (no newlines, no control characters) and
 * short enough that a hostile client cannot bloat the logs.
 */
const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && VALID_REQUEST_ID.test(value);
}

/**
 * Returns the caller's request id when it is safe to reuse, otherwise a fresh
 * one. Accepts `string | string[] | undefined` because Node's header map can
 * yield an array for a repeated header.
 */
export function resolveRequestId(headerValue: string | string[] | undefined): string {
  if (Array.isArray(headerValue)) {
    const [first] = headerValue;
    return isValidRequestId(first) ? first : randomUUID();
  }

  return isValidRequestId(headerValue) ? headerValue : randomUUID();
}
