import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useThemeStore } from './theme-store';

import { applyTheme, persistTheme, THEME_STORAGE_KEY } from '@/lib/theme';

/**
 * The theme preference (2026-11-29 audit).
 *
 * "System" was unselectable: choosing it applied the resolved theme *and* stored
 * that resolution, so the toggle came back showing Sun/Moon after a reload and live
 * OS following stopped. These tests are about what is **stored**, because that is
 * what the next page load reads.
 */
describe('theme store', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    document.documentElement.style.colorScheme = '';
    useThemeStore.setState({ preference: 'system', resolved: 'light' });
  });

  it('stores `system` when the user chooses to follow the OS', () => {
    useThemeStore.getState().setPreference('system');

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(useThemeStore.getState().preference).toBe('system');
  });

  it('stores the explicit preference and paints it', () => {
    useThemeStore.getState().setPreference('dark');

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(useThemeStore.getState().resolved).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('keeps following the OS after a system change without rewriting the choice', () => {
    useThemeStore.setState({ preference: 'system', resolved: 'light' });

    // The listener calls this on every OS change; it must not persist a resolution.
    const before = localStorage.getItem(THEME_STORAGE_KEY);
    useThemeStore.getState().syncWithSystem();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(before);
    expect(useThemeStore.getState().preference).toBe('system');
  });

  it('ignores a system change once an explicit theme was chosen', () => {
    useThemeStore.setState({ preference: 'dark', resolved: 'dark' });

    useThemeStore.getState().syncWithSystem();

    expect(useThemeStore.getState().resolved).toBe('dark');
  });

  it('writes the preference without touching the document', () => {
    // `persistTheme` and `applyTheme` are separate responsibilities; a caller that
    // only wants to remember a choice must not repaint.
    applyTheme('light');
    document.documentElement.classList.remove('dark');

    persistTheme('dark');

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });
});

describe('theme store persistence failure', () => {
  it('still applies the theme when storage throws', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    expect(() => useThemeStore.getState().setPreference('dark')).not.toThrow();
    expect(useThemeStore.getState().resolved).toBe('dark');

    setItem.mockRestore();
  });
});
