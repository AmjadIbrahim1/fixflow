import type { Language } from './direction.js';

/** Map a language code to the Intl locale, including its numbering system. */
const INTL_LOCALE: Record<Language, string> = {
  ar: 'ar-EG',
  en: 'en-GB',
};

/** Storage and reporting are Gregorian; this is never configurable today. */
const CALENDAR = 'gregory';

/**
 * Locale for *data*: tables, metrics, invoices.
 *
 * `-u-nu-latn` forces the Latin numbering system even in Arabic. Arabic-Indic
 * digits look correct in prose but break column alignment, copy-paste into
 * spreadsheets, and comparison at a glance. Prose uses `formatProseNumber`.
 */
function dataLocale(language: Language): string {
  return `${INTL_LOCALE[language]}-u-nu-latn-ca-${CALENDAR}`;
}

/** Locale for *prose*, which keeps the language's native digits. */
function proseLocale(language: Language): string {
  return `${INTL_LOCALE[language]}-u-ca-${CALENDAR}`;
}

export interface NumberFormatOptions {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}

/** Formats a number for data display: Western digits, grouped. */
export function formatNumber(
  value: number,
  language: Language,
  options: NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(dataLocale(language), {
    minimumFractionDigits: options.minimumFractionDigits ?? 0,
    maximumFractionDigits: options.maximumFractionDigits ?? 0,
  }).format(value);
}

/** Formats a number for prose, keeping Arabic-Indic digits in Arabic. */
export function formatProseNumber(value: number, language: Language): string {
  return new Intl.NumberFormat(proseLocale(language)).format(value);
}

/**
 * Formats an EGP amount.
 *
 * The MVP is single-currency (EGP) per the billing ruling, but the function
 * takes a currency so the call sites are already shaped for a second one.
 */
export function formatCurrency(value: number, language: Language, currency = 'EGP'): string {
  return new Intl.NumberFormat(`${dataLocale(language)}`, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/** Formats a calendar date. */
export function formatDate(value: Date | string | number, language: Language): string {
  return new Intl.DateTimeFormat(dataLocale(language), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(toDate(value));
}

/** Formats a date with a time component. */
export function formatDateTime(value: Date | string | number, language: Language): string {
  return new Intl.DateTimeFormat(dataLocale(language), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(toDate(value));
}

/** Formats a timestamp relative to `now` ("5 minutes ago"). */
export function formatRelative(
  value: Date | string | number,
  language: Language,
  now: Date = new Date(),
): string {
  const target = toDate(value);
  const diffMs = target.getTime() - now.getTime();
  const diffMinutes = Math.round(diffMs / 60_000);

  const formatter = new Intl.RelativeTimeFormat(dataLocale(language), { numeric: 'auto' });

  if (Math.abs(diffMinutes) < 60) return formatter.format(diffMinutes, 'minute');
  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) return formatter.format(diffHours, 'hour');
  const diffDays = Math.round(diffHours / 24);
  return formatter.format(diffDays, 'day');
}

/**
 * Formats an SLA deadline as time remaining or time overdue.
 *
 * Deliberately not a timestamp: an operator scanning a queue needs to know
 * "two hours overdue", not when the deadline was. The sign is expressed in
 * words so it survives translation and does not depend on reading a `-`.
 */
export function formatDeadline(
  deadline: Date | string | number,
  language: Language,
  now: Date = new Date(),
): string {
  const target = toDate(deadline);
  const diffMs = target.getTime() - now.getTime();
  const overdue = diffMs < 0;
  const absolute = Math.abs(diffMs);

  const totalMinutes = Math.floor(absolute / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const days = Math.floor(hours / 24);

  const locale = dataLocale(language);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'always' });

  let amount: string;
  if (days >= 1) {
    amount = relative.format(overdue ? -days : days, 'day');
  } else if (hours >= 1) {
    amount = relative.format(overdue ? -hours : hours, 'hour');
  } else {
    amount = relative.format(overdue ? -totalMinutes : totalMinutes, 'minute');
  }

  const labels =
    language === 'ar' ? { overdue: 'متأخر', left: 'متبقي' } : { overdue: 'Overdue', left: 'Left' };

  return overdue ? `${labels.overdue} · ${amount}` : `${labels.left} · ${amount}`;
}
