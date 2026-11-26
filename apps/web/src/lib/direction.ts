/** Languages the product ships. Arabic is the default: the market is Egypt. */
export type Language = 'ar' | 'en';

export type Direction = 'rtl' | 'ltr';

export const SUPPORTED_LANGUAGES: readonly Language[] = ['ar', 'en'];
export const DEFAULT_LANGUAGE: Language = 'ar';
export const LANGUAGE_STORAGE_KEY = 'ff-lang';

/** True for languages written right-to-left. */
export function isRtl(language: Language): boolean {
  return language === 'ar';
}

/** Document direction for a language. */
export function resolveDirection(language: Language): Direction {
  return isRtl(language) ? 'rtl' : 'ltr';
}

/**
 * Normalises anything language-shaped into a supported language.
 *
 * Accepts regional tags (`ar-EG`, `en-GB`) by taking the base subtag, because
 * `navigator.language` always includes one on some platforms. An unsupported
 * language falls back to the product default rather than to English.
 */
export function clampLanguage(value: string | null | undefined): Language {
  if (!value) return DEFAULT_LANGUAGE;
  const base = value.toLowerCase().split('-')[0];
  return SUPPORTED_LANGUAGES.includes(base as Language) ? (base as Language) : DEFAULT_LANGUAGE;
}

/** Reads the stored language, falling back to the product default. */
export function readStoredLanguage(): Language {
  try {
    return clampLanguage(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

/**
 * Applies language and direction to the document.
 *
 * `dir` goes on `<html>` rather than a wrapper so that scrolling, native
 * controls, and portal containers all follow the reading direction.
 */
export function applyLanguage(language: Language): void {
  const root = document.documentElement;
  root.lang = language;
  root.dir = resolveDirection(language);

  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Best effort; the language still applies for this session.
  }
}
