/**
 * The languages the product ships in.
 *
 * Arabic is the default: the product is Arabic-first and English is the
 * secondary locale. Declared once here so the database default, the API
 * contracts, the stored `users.locale`, and the web `dir` all agree — a typo in
 * one of them would otherwise produce a user whose UI cannot render.
 */
export const LOCALES = ['ar', 'en'] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'ar';

export function isLocale(value: unknown): value is Locale {
  return value === 'ar' || value === 'en';
}

/** Text direction, needed by every renderer that supports both locales. */
export function directionOf(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}
