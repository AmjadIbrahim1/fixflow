import { describe, expect, it } from 'vitest';

import { setupI18n, changeLanguage } from './index';

describe('i18n setup', () => {
  it('starts in Arabic by default', async () => {
    const instance = await setupI18n('ar');

    expect(instance.language).toBe('ar');
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('translates a known key in Arabic', async () => {
    const instance = await setupI18n('ar');

    expect(instance.t('actions.save')).toBe('حفظ');
  });

  it('translates the same key in English', async () => {
    const instance = await setupI18n('en');

    expect(instance.t('actions.save')).toBe('Save');
  });

  it('sets direction to ltr for English', async () => {
    await setupI18n('en');

    expect(document.documentElement.dir).toBe('ltr');
  });

  it('switches language and direction together', async () => {
    const instance = await setupI18n('ar');
    expect(document.documentElement.dir).toBe('rtl');

    await changeLanguage('en');

    expect(instance.language).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('en');
  });

  it('persists the chosen language', async () => {
    await setupI18n('ar');
    await changeLanguage('en');

    expect(localStorage.getItem('ff-lang')).toBe('en');
  });

  it('interpolates values', async () => {
    const instance = await setupI18n('en');
    instance.addResource('en', 'translation', 'test.greeting', 'Hello {{name}}');

    expect(instance.t('test.greeting', { name: 'Sara' })).toBe('Hello Sara');
  });

  it('sets the document title from the active language on setup', async () => {
    await setupI18n('ar');
    expect(document.title).toBe('FixFlow — إدارة عمليات الصيانة');

    await setupI18n('en');
    expect(document.title).toBe('FixFlow — Maintenance operations');
  });

  it('updates the document title when the language changes', async () => {
    await setupI18n('ar');
    expect(document.title).toContain('إدارة عمليات الصيانة');

    await changeLanguage('en');

    expect(document.title).toBe('FixFlow — Maintenance operations');
  });

  it('keeps the meta description in step with the language', async () => {
    const description = document.createElement('meta');
    description.setAttribute('name', 'description');
    document.head.append(description);

    await setupI18n('ar');
    const arabic = description.getAttribute('content');
    expect(arabic).toContain('منصة متكاملة');

    await changeLanguage('en');
    const english = description.getAttribute('content');
    expect(english).toContain('maintenance and operations platform');
    expect(english).not.toBe(arabic);
  });
});
