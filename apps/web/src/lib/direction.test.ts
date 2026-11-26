import { describe, expect, it } from 'vitest';

import {
  clampLanguage,
  isRtl,
  LANGUAGE_STORAGE_KEY,
  readStoredLanguage,
  resolveDirection,
} from './direction.js';

describe('isRtl', () => {
  it('treats Arabic as right-to-left', () => {
    expect(isRtl('ar')).toBe(true);
  });

  it('treats English as left-to-right', () => {
    expect(isRtl('en')).toBe(false);
  });
});

describe('resolveDirection', () => {
  it('maps a language to its document direction', () => {
    expect(resolveDirection('ar')).toBe('rtl');
    expect(resolveDirection('en')).toBe('ltr');
  });
});

describe('clampLanguage', () => {
  it('accepts a supported language', () => {
    expect(clampLanguage('en')).toBe('en');
    expect(clampLanguage('ar')).toBe('ar');
  });

  it('handles a regional tag by taking the base language', () => {
    expect(clampLanguage('ar-EG')).toBe('ar');
    expect(clampLanguage('en-GB')).toBe('en');
  });

  it('falls back to Arabic for an unsupported language', () => {
    // Arabic is the product default because the market is Egypt.
    expect(clampLanguage('fr')).toBe('ar');
    expect(clampLanguage(null)).toBe('ar');
  });
});

describe('readStoredLanguage', () => {
  it('returns the stored language', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');

    expect(readStoredLanguage()).toBe('en');
  });

  it('defaults to Arabic when nothing is stored', () => {
    localStorage.clear();

    expect(readStoredLanguage()).toBe('ar');
  });
});
