import { describe, expect, it } from 'vitest';

import ar from './locales/ar.json';
import en from './locales/en.json';

/**
 * Guards the screens a reviewer will actually open.
 *
 * Bilingual products break in one specific way: a new screen is written in the
 * developer's language and never wired to the catalogue, so the Arabic UI is
 * half English. That is invisible in an English screenshot and obvious to the
 * target user, so it is checked here rather than left to review.
 *
 * This is a *completeness* check on the catalogue, not a ban on literals: every
 * screen has to name its own copy and its delivery phase through translation
 * keys. Proper nouns (`FixFlow`, `FF`) and values passed in as props are fine.
 */
const KEY_PREFIXES = [
  'app.',
  'meta.',
  'nav.',
  'actions.',
  'state.',
  'notFound.',
  'placeholder.',
  'landing.',
  'auth.',
  'theme.',
  'language.',
  // P4-T4: the property hierarchy screens. Each group is a screen or a
  // resource's vocabulary, not a bucket for leftovers.
  'properties.',
  'buildings.',
  'units.',
  'assets.',
  'requests.',
  // P6-T5: the technician workspace.
  'workOrders.',
];

function lookup(locale: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
}

describe('screen copy comes from the catalogue', () => {
  it('defines the placeholder copy for every placeholder screen', () => {
    // Only the screens that still are placeholders. The others are real screens
    // now, and their placeholder copy was removed along with the placeholder.
    for (const screen of ['dashboard', 'settings']) {
      for (const field of ['description', 'body']) {
        const key = `placeholder.${screen}.${field}`;
        expect(lookup(ar, key), `ar:${key}`).toEqual(expect.any(String));
        expect(lookup(en, key), `en:${key}`).toEqual(expect.any(String));
      }
    }
  });

  it('provides an interpolation slot for the delivery phase', () => {
    expect(ar.placeholder.deliveredIn).toContain('{{phase}}');
    expect(en.placeholder.deliveredIn).toContain('{{phase}}');
  });

  it('has copy for the not-found screen in both languages', () => {
    for (const key of ['title', 'body', 'backHome']) {
      expect(lookup(ar, `notFound.${key}`)).toEqual(expect.any(String));
      expect(lookup(en, `notFound.${key}`)).toEqual(expect.any(String));
    }
  });

  it('has a document title and description in both languages', () => {
    expect(ar.meta.title).toContain('FixFlow');
    expect(en.meta.title).toContain('FixFlow');
    expect(ar.meta.description.length).toBeGreaterThan(20);
    expect(en.meta.description.length).toBeGreaterThan(20);
  });

  it('keeps the catalogue free of stray top-level groups', () => {
    // A typo in a top-level group silently orphans every key under it, because
    // i18n happily serves `undefined` for a path that does not exist.
    const groups = new Set(KEY_PREFIXES.map((prefix) => prefix.slice(0, -1)));
    const actual = Object.keys(ar);
    expect(actual.filter((key) => !groups.has(key))).toEqual([]);
    expect(Object.keys(en).filter((key) => !groups.has(key))).toEqual([]);
  });
});
