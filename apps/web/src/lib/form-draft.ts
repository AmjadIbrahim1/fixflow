/**
 * Form drafts, kept in `localStorage` (edgeCases Q6).
 *
 * A session can expire while a long form is half-filled. Losing what someone
 * typed because they were slow is the kind of failure users read as "this site
 * eats my work", so the form saves itself and restores on the way back from
 * sign-in.
 *
 * Scope: the value is stored per form key, not per user. Two people sharing a
 * browser would see each other's draft, so nothing secret may be stored here —
 * which is why only search terms and organization names are drafted, never
 * passwords.
 */
const PREFIX = 'ff-draft:';

export function saveDraft(key: string, values: Record<string, string>): void {
  try {
    localStorage.setItem(`${PREFIX}${key}`, JSON.stringify(values));
  } catch {
    // Storage can be full or disabled; a draft is a convenience, not a promise.
  }
}

export function readDraft<T = Record<string, string>>(key: string): T | null {
  try {
    const raw = localStorage.getItem(`${PREFIX}${key}`);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;

    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    );
    return Object.fromEntries(entries) as T;
  } catch {
    return null;
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(`${PREFIX}${key}`);
  } catch {
    // Nothing to do: the entry either goes away or the next read overwrites it.
  }
}

/**
 * Removes every draft on this origin. Sign-out is the lifecycle boundary: a
 * draft belongs to the person who typed it, and the next account on a shared
 * browser must not open a form prefilled with someone else's request text.
 */
export function clearAllDrafts(): void {
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key !== null && key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // Storage can be disabled; the session is ending either way.
  }
}
