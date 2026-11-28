import { Buffer } from 'node:buffer';

import { AppError, type PermissionKey } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Keyset pagination cursors (Q62).
 *
 * A cursor is the sort key of the last row on the page, encoded so a client
 * treats it as opaque. Offset pagination is what this replaces: with
 * `offset=20` and a row inserted between two fetches, the row that was at
 * position 20 moves to 21 and the reader never sees it. For a property list an
 * operator pages through while colleagues add buildings, that is a silent
 * omission — the worst kind of bug on an operations screen.
 *
 * Encoding rather than returning `{createdAt, id}` in the body: a client that
 * can construct its own cursor can point at a row it has not been authorised to
 * see, and then the "cursor" is a request for arbitrary data. Opaque also leaves
 * the sort key free to change without a breaking API change.
 *
 * The payload is validated on the way in, so a hand-crafted cursor produces
 * `400 VALIDATION_ERROR` instead of a PostgreSQL cast error.
 */
const cursorPayloadSchema = z.object({
  /** ISO-8601 timestamp of the last row's `created_at`. */
  t: z.string().datetime(),
  /** UUID of the last row, the tiebreaker for identical timestamps. */
  i: z.string().uuid(),
});

export type PropertyCursor = z.infer<typeof cursorPayloadSchema>;

export function encodeCursor(payload: PropertyCursor): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): PropertyCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }

  const result = cursorPayloadSchema.safeParse(parsed);
  if (!result.success) throw invalidCursor();
  return result.data;
}

function invalidCursor(): AppError {
  return new AppError('VALIDATION_ERROR', 400, 'رابط الصفحة التالية غير صالح.', [
    { path: 'cursor', message: 'cursor is malformed' },
  ]);
}

/**
 * The caller's authority inside a tenant, as the guards established it.
 *
 * Passed to the service rather than read from a request: the service is the layer
 * a future job or a second route calls, and a permission check that only exists
 * in the HTTP layer is a check that can be bypassed by the next caller.
 */
export interface TenantScope {
  tenantId: string;
  membershipId: string;
  permissions: ReadonlySet<PermissionKey>;
}
