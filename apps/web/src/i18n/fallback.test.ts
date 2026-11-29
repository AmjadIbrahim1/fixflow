import { describe, expect, it } from 'vitest';

import { setupI18n } from './index';

/**
 * Missing-key behaviour (P2-T4).
 *
 * The plan asks for one guarantee: "missing key falls back to English then to the
 * key". That ordering is what makes the two failure modes distinguishable — an
 * untranslated string still reads as a sentence, while a key that exists nowhere
 * is loud. It was documented in `index.ts` and never asserted.
 */
describe('missing translation keys', () => {
  it('renders the key path when no language defines it', async () => {
    const instance = await setupI18n('ar');

    const rendered = instance.t('this.key.does.not.exist');

    // Loud on purpose: a blank string would look like a layout gap, and the key
    // path points straight at what is missing.
    expect(rendered).toBe('this.key.does.not.exist');
  });

  it('falls back to the other language rather than the key', async () => {
    const instance = await setupI18n('ar');

    // A key added to only one catalogue. `fallbackLng` is the product default
    // (Arabic), so English is the side that gets served — the point is that the
    // sentence appears at all rather than the path.
    instance.addResource('en', 'translation', 'test.onlyEnglish', 'Only in English');

    expect(instance.t('test.onlyEnglish')).toBe('Only in English');
  });

  it('prefers the active language when it has the key', async () => {
    const instance = await setupI18n('en');

    instance.addResource('ar', 'translation', 'test.both', 'في اللغتين');
    instance.addResource('en', 'translation', 'test.both', 'In both');

    expect(instance.t('test.both')).toBe('In both');
  });

  it('interpolates before falling back, not after', async () => {
    const instance = await setupI18n('ar');

    instance.addResource('en', 'translation', 'test.greeting2', 'Hello {{name}}');

    // A fallback that dropped the options would render the placeholder literally.
    expect(instance.t('test.greeting2', { name: 'Sara' })).toBe('Hello Sara');
  });

  it('treats an empty translation as present rather than missing', async () => {
    const instance = await setupI18n('ar');

    // Documented, not endorsed: i18next serves `''` when a key exists and is
    // empty. `locales.test.ts` forbids empty values in both catalogues, so this
    // cannot happen through a shipped locale — but a test that expected fallback
    // here would encode a rule the library does not have.
    instance.addResource('ar', 'translation', 'test.empty', '');

    expect(instance.t('test.empty')).toBe('');
  });

  it('interpolates a count in both languages from a shipped-shaped key', async () => {
    const instance = await setupI18n('en');

    // The catalogue expresses counts with `{{count}}` inside a plain string
    // ("Bedrooms: {{count}}", "أُعيد فتحه {{count}} مرة") rather than i18next's
    // plural-suffix objects. Asserting a six-category Arabic plural here would
    // test a feature the product does not use, and would pass while the keys
    // that *are* shipped stayed broken — so this mirrors the real shape.
    instance.addResource('en', 'translation', 'test.items', '{{count}} items');
    instance.addResource('ar', 'translation', 'test.items', '{{count}} عنصر');

    expect(instance.t('test.items', { count: 5 })).toBe('5 items');

    await instance.changeLanguage('ar');
    expect(instance.t('test.items', { count: 5 })).toBe('5 عنصر');
  });

  it('falls back to the other language inside a count interpolation', async () => {
    const instance = await setupI18n('ar');

    // The two behaviours compose: the sentence comes from English *and* its
    // placeholder is filled. A fallback that resolved the string but dropped the
    // options would render "Bedrooms: {{count}}" verbatim.
    instance.addResource('en', 'translation', 'test.bedrooms', 'Bedrooms: {{count}}');

    expect(instance.t('test.bedrooms', { count: 3 })).toBe('Bedrooms: 3');
  });
});
