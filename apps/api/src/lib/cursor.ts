import { Buffer } from 'node:buffer';

import { AppError } from '@fixflow/shared';
import { z } from 'zod';

/**
 * Keyset pagination, shared by every list endpoint (Q62).
 *
 * A cursor is the sort key of the last row on the page, encoded so a client
 * treats it as opaque. Offset pagination is what this replaces: with
 * `offset=20` and a row inserted between two fetches, the row that was at
 * position 20 moves to 21 and the reader never sees it. For a list an operator
 * pages through while colleagues add rows, that is a silent omission — the worst
 * kind of bug on an operations screen.
 *
 * Encoding rather than returning `{createdAt, id}` in the body: a client that can
 * construct its own cursor can point at a row it has not been authorised to see,
 * and then the "cursor" is a request for arbitrary data. Opaque also leaves the
 * sort key free to change without a breaking API change.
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

export type PageCursor = z.infer<typeof cursorPayloadSchema>;

/** Rows per page when the query string omits `limit`. */
export const DEFAULT_PAGE_SIZE = 25;

export function encodeCursor(payload: PageCursor): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string): PageCursor {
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

/**
 * Turns an over-fetched page into the response envelope.
 *
 * Callers fetch `limit + 1` rows: the extra row is how "there is another page"
 * is answered without a second `count(*)` query, and without claiming a next page
 * when the page happened to be exact. One implementation, so two list endpoints
 * cannot disagree about what `nextCursor: null` means.
 */
export function paginate<TRow extends { createdAt: Date; id: string }, TOut>(
  rows: TRow[],
  limit: number,
  map: (row: TRow) => TOut,
): { data: TOut[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page.at(-1);

  return {
    data: page.map(map),
    nextCursor:
      rows.length > limit && last !== undefined
        ? encodeCursor({ t: last.createdAt.toISOString(), i: last.id })
        : null,
  };
}

function invalidCursor(): AppError {
  return new AppError('VALIDATION_ERROR', 400, 'رابط الصفحة التالية غير صالح.', [
    { path: 'cursor', message: 'cursor is malformed' },
  ]);
}
