import { describe, expect, it, beforeEach } from 'vitest';

import {
  applyTheme,
  persistTheme,
  readStoredTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
} from './theme.js';

describe('resolveTheme', () => {
  it('returns the explicit preference unchanged', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('follows the system preference when set to system', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });
});

describe('readStoredTheme', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to system when nothing is stored', () => {
    expect(readStoredTheme()).toBe('system');
  });

  it('reads a stored preference', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');

    expect(readStoredTheme()).toBe('dark');
  });

  it('ignores a stored value that is not a valid preference', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'chartreuse');

    expect(readStoredTheme()).toBe('system');
  });
});

describe('applyTheme', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    document.documentElement.style.colorScheme = '';
  });

  it('adds the dark class for the dark theme', () => {
    applyTheme('dark');

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('removes the dark class for the light theme', () => {
    document.documentElement.classList.add('dark');

    applyTheme('light');

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('does not persist the resolved theme, only paint it', () => {
    // The bug this pins: `applyTheme` used to write `dark`/`light`, so choosing
    // "System" stored its *result* and the preference could never be read back.
    applyTheme('dark');

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});

describe('persistTheme', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('stores the preference itself, including `system`', () => {
    persistTheme('system');

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(readStoredTheme()).toBe('system');
  });

  it('round-trips every preference', () => {
    for (const preference of ['light', 'dark', 'system'] as const) {
      persistTheme(preference);
      expect(readStoredTheme()).toBe(preference);
    }
  });
});
