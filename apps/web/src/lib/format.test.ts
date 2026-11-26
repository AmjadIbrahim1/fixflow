import { describe, expect, it } from 'vitest';

import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatDeadline,
  formatNumber,
  formatProseNumber,
  formatRelative,
} from './format.js';

const AR = 'ar' as const;
const EN = 'en' as const;

describe('formatNumber', () => {
  it('uses Western digits for both languages, as data tables require', () => {
    // Arabic-Indic digits in a table break column alignment and scanning, so
    // the data formatter forces the Latin numbering system.
    expect(formatNumber(1234, EN)).toBe('1,234');
    expect(formatNumber(1234, AR)).toBe('1,234');
  });

  it('groups thousands', () => {
    expect(formatNumber(1_000_000, EN)).toBe('1,000,000');
  });

  it('formats decimals to the requested precision', () => {
    expect(formatNumber(12.345, EN, { maximumFractionDigits: 2 })).toBe('12.35');
  });

  it('handles zero and negatives', () => {
    expect(formatNumber(0, EN)).toBe('0');
    expect(formatNumber(-42, EN)).toBe('-42');
  });
});

describe('formatProseNumber', () => {
  it('uses Arabic-Indic digits for Arabic prose', () => {
    expect(formatProseNumber(1234, AR)).toContain('١');
  });

  it('uses Western digits for English prose', () => {
    expect(formatProseNumber(1234, EN)).toBe('1,234');
  });
});

describe('formatCurrency', () => {
  it('formats EGP with two decimals', () => {
    const formatted = formatCurrency(1500.5, EN);

    expect(formatted).toContain('1,500.50');
    expect(formatted).toContain('EGP');
  });

  it('is stable across languages in its numeric part', () => {
    expect(formatCurrency(99, AR)).toContain('99.00');
  });
});

describe('formatDate', () => {
  it('renders a Gregorian date with Western digits', () => {
    const formatted = formatDate(new Date('2026-03-09T12:00:00Z'), EN);

    expect(formatted).toContain('2026');
    expect(formatted).toMatch(/\d/);
  });

  it('renders in Arabic without switching to a Hijri calendar', () => {
    // Gregorian is the storage and display default; Hijri is a user setting
    // that arrives later, so the base formatter must not surprise anyone.
    const formatted = formatDate(new Date('2026-03-09T12:00:00Z'), AR);

    expect(formatted).toMatch(/[0-9\u0660-\u0669]/);
  });

  it('accepts an ISO string', () => {
    expect(formatDate('2026-03-09T12:00:00Z', EN)).toContain('2026');
  });
});

describe('formatDateTime', () => {
  it('includes an hour component', () => {
    const formatted = formatDateTime(new Date('2026-03-09T12:00:00Z'), EN);

    expect(formatted).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe('formatRelative', () => {
  it('describes a past time in relative terms', () => {
    const now = new Date('2026-03-09T12:00:00Z');
    const fiveMinutesAgo = new Date('2026-03-09T11:55:00Z');

    const formatted = formatRelative(fiveMinutesAgo, EN, now);

    expect(formatted.toLowerCase()).toContain('minute');
  });
});

describe('formatDeadline', () => {
  it('reports overdue durations rather than a timestamp', () => {
    const now = new Date('2026-03-09T12:00:00Z');
    const twoHoursAgo = new Date('2026-03-09T10:00:00Z');

    expect(formatDeadline(twoHoursAgo, EN, now)).toMatch(/overdue/i);
  });

  it('reports remaining time for a future deadline', () => {
    const now = new Date('2026-03-09T12:00:00Z');
    const inThreeHours = new Date('2026-03-09T15:00:00Z');

    expect(formatDeadline(inThreeHours, EN, now)).toMatch(/left|in /i);
  });

  it('does not lose sign information across languages', () => {
    const now = new Date('2026-03-09T12:00:00Z');
    const overdue = new Date('2026-03-09T09:00:00Z');

    expect(formatDeadline(overdue, AR, now)).not.toBe(formatDeadline(now, AR, now));
  });
});
