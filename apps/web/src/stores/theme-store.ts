import { create } from 'zustand';

import type { ResolvedTheme, ThemePreference } from '@/lib/theme';

import {
  applyTheme,
  persistTheme,
  readStoredTheme,
  resolveTheme,
  systemPrefersDark,
} from '@/lib/theme';

interface ThemeState {
  /** What the user chose. */
  preference: ThemePreference;
  /** What is actually painted. */
  resolved: ResolvedTheme;
  setPreference: (preference: ThemePreference) => void;
  /** Re-resolve after an OS change, but only while following the system. */
  syncWithSystem: () => void;
}

/**
 * Theme store.
 *
 * Small and client-only, which is exactly what Zustand is for. Server state
 * lives in TanStack Query; putting a theme flag there would give it a cache
 * lifetime and a refetch policy it does not need.
 */
export const useThemeStore = create<ThemeState>((set, get) => ({
  preference: readStoredTheme(),
  resolved: resolveTheme(readStoredTheme(), systemPrefersDark()),

  setPreference: (preference) => {
    const resolved = resolveTheme(preference, systemPrefersDark());
    applyTheme(resolved);
    // The preference, not the resolution: storing `dark` for a `system` choice is
    // what made the choice impossible to come back to.
    persistTheme(preference);
    set({ preference, resolved });
  },

  syncWithSystem: () => {
    if (get().preference !== 'system') return;
    const resolved = resolveTheme('system', systemPrefersDark());
    // An OS change is not a user choice, so nothing is persisted here either.
    applyTheme(resolved);
    set({ resolved });
  },
}));

/**
 * Keeps `system` mode live.
 *
 * Registered by the provider, not at module load, so importing the store in a
 * test does not attach a listener to the real window.
 */
export function watchSystemTheme(): () => void {
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = () => {
    useThemeStore.getState().syncWithSystem();
  };

  query.addEventListener('change', handler);
  return () => query.removeEventListener('change', handler);
}
