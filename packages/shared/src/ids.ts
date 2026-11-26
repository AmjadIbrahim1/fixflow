import { uuidv7 as uuidv7Impl } from 'uuidv7';

/**
 * Generates a time-ordered UUIDv7.
 *
 * UUIDv7 is used for every primary key: unlike UUIDv4 it sorts by creation
 * time, so B-tree indexes stay compact and cursor pagination over `id` works
 * without an extra created-at tiebreak.
 */
export function uuidv7(): string {
  return uuidv7Impl();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Returns true for any canonical UUID string, regardless of version. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/** Returns true only for UUIDv7 strings (the version nybble must be `7`). */
export function isUuidv7(value: unknown): value is string {
  return isUuid(value) && value[14] === '7';
}
