/**
 * Reading a raw driver result (P8-T6).
 *
 * Drizzle's `execute` passes through whatever the `pg` driver returned, and that
 * shape has changed across versions and between `pg` and pooled wrappers: some
 * releases hand back `rows` on the result, others return the array itself. Every
 * raw-SQL helper in this package needs the same two-line guess, and three copies
 * of a guess is how one of them quietly returns `[]` after an upgrade.
 */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}
