import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import ar from './locales/ar.json';
import en from './locales/en.json';

/**
 * Flattens a nested translation object into dotted key paths.
 *
 * Used to compare the two locale files: a key present in one language and
 * missing in the other renders as a raw key path to the user, which is the most
 * common way a bilingual product breaks.
 */
function flattenKeys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }

  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    flattenKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

describe('translation resources', () => {
  const arKeys = flattenKeys(ar).sort();
  const enKeys = flattenKeys(en).sort();

  it('defines the same keys in Arabic and English', () => {
    expect(arKeys).toEqual(enKeys);
  });

  it('has no empty strings in either language', () => {
    const empties = (locale: Record<string, unknown>, name: string): string[] =>
      flattenKeys(locale)
        .filter((key) => {
          const value = key
            .split('.')
            .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], locale);
          return typeof value !== 'string' || value.trim().length === 0;
        })
        .map((key) => `${name}:${key}`);

    expect(empties(ar as Record<string, unknown>, 'ar')).toEqual([]);
    expect(empties(en as Record<string, unknown>, 'en')).toEqual([]);
  });

  it('actually translates rather than copying English into Arabic', () => {
    // A duplicated English string in the Arabic file is the most common sign a
    // new key was added and only one locale was updated.
    const englishOnly = arKeys.filter((key) => {
      const lookup = (locale: unknown): string | undefined =>
        key
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], locale) as
          string | undefined;

      const arValue = lookup(ar);
      const enValue = lookup(en);
      const isProperNoun = /^(FixFlow|English|العربية)$/.test(arValue ?? '');

      return arValue === enValue && !isProperNoun;
    });

    expect(englishOnly).toEqual([]);
  });

  it('covers the navigation and action vocabulary the shell needs', () => {
    for (const key of ['nav.dashboard', 'nav.requests', 'actions.save', 'actions.cancel']) {
      expect(arKeys).toContain(key);
    }
  });

  it('keeps the pre-paint copy in index.html equal to the Arabic locale', () => {
    // index.html sets <title> and the description before the bundle runs, so the
    // first paint is never a raw key. Those two strings are duplicated from the
    // Arabic locale by necessity; this test is what stops them drifting.
    //
    // Vitest runs with the package root as cwd, and `import.meta.url` is not a
    // file: URL under jsdom, so the path is resolved from the working directory.
    const htmlPath = resolve(process.cwd(), 'index.html');
    expect(existsSync(htmlPath)).toBe(true);

    const html = readFileSync(htmlPath, 'utf8');

    expect(html).toContain(`<title>${ar.meta.title}</title>`);
    expect(html).toContain(ar.meta.description);
  });
});
