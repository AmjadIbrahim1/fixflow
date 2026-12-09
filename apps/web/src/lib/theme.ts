/** The user's stored choice. `system` defers to the OS. */
export type ThemePreference = 'light' | 'dark' | 'system';

/** The theme actually applied, after resolving `system`. */
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'ff-theme';

const VALID_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'system'];

/**
 * Resolves a preference to the theme to paint.
 *
 * Separated from the DOM so the decision can be tested without a browser, and
 * so the pre-paint script in `public/theme-init.js` (loaded from `index.html`)
 * and the React provider can never disagree about the rule.
 */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'system') {
    return systemPrefersDark ? 'dark' : 'light';
  }
  return preference;
}

/** Reads the stored preference, falling back to `system` for absent or junk values. */
export function readStoredTheme(): ThemePreference {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return VALID_PREFERENCES.includes(stored as ThemePreference)
      ? (stored as ThemePreference)
      : 'system';
  } catch {
    // Private mode or a blocked storage API: system is a safe default.
    return 'system';
  }
}

/**
 * Applies a resolved theme to the document.
 *
 * Deliberately **does not persist**: what is stored is the user's *preference*, and
 * `system` is a preference. Writing the resolved value here is what used to make
 * "System" unselectable — choosing it stored `dark` or `light`, the toggle then
 * showed Sun/Moon, and live OS following died after one switch.
 *
 * The class lives on `<html>` so portalled content (dialogs, toasts, dropdowns)
 * inherits it — those mount outside the app's root element.
 */
export function applyTheme(theme: ResolvedTheme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  // Keeps native controls (scrollbars, date pickers) in the matching scheme.
  root.style.colorScheme = theme;
}

/** Records the user's choice. `system` is stored as itself, not as its result. */
export function persistTheme(preference: ThemePreference): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Persistence is best-effort; the theme still applied for this session.
  }
}

/** True when the OS currently prefers a dark interface. */
export function systemPrefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}
