import { create } from 'zustand';

import { changeLanguage } from '@/i18n';
import { applyLanguage, readStoredLanguage, type Language } from '@/lib/direction';

interface LanguageState {
  language: Language;
  setLanguage: (language: Language) => Promise<void>;
}

/**
 * Language store.
 *
 * The language drives both i18next and the document `dir`, so both are updated
 * in one action — a mismatch between the two leaves the UI half-flipped, which
 * is worse than either direction alone.
 */
export const useLanguageStore = create<LanguageState>((set) => ({
  language: readStoredLanguage(),

  setLanguage: async (language) => {
    await changeLanguage(language);
    applyLanguage(language);
    set({ language });
  },
}));
