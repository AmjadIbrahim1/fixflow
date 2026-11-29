import i18next, { type i18n as I18nInstance } from 'i18next';
import { initReactI18next } from 'react-i18next';

import ar from './locales/ar.json';
import en from './locales/en.json';

import { applyLanguage, readStoredLanguage, type Language } from '@/lib/direction';

/**
 * Translation resources.
 *
 * Bundled rather than fetched: the app has two locales and one page of strings
 * per feature, so an HTTP backend would add a round trip and a loading state to
 * every first paint. Revisit if the catalogue grows past a few hundred KB.
 */
export const resources = {
  ar: { translation: ar },
  en: { translation: en },
} as const;

/**
 * Applies the translated document title and description.
 *
 * The browser tab, the bookmark, and the search result are all part of the
 * interface, so they follow the chosen language like everything else. `index.html`
 * carries the same two strings for the pre-paint script; a test keeps the copies
 * equal so they cannot drift.
 */
export function applyDocumentMeta(instance: I18nInstance): void {
  document.title = instance.t('meta.title');

  const description = document.querySelector('meta[name="description"]');
  if (description) {
    description.setAttribute('content', instance.t('meta.description'));
  }
}

/**
 * Tracks the active instance.
 *
 * `changeLanguage` must act on the *same* instance the app rendered with. Using
 * the module-level singleton would break as soon as a test (or a second React
 * root) creates its own instance, so the active one is stored explicitly.
 */
let activeInstance: I18nInstance | undefined;

/** Initialises i18next and makes the instance active. */
export async function setupI18n(language?: Language): Promise<I18nInstance> {
  const initialLanguage = language ?? readStoredLanguage();

  const instance = i18next.createInstance();

  await instance.use(initReactI18next).init({
    resources,
    lng: initialLanguage,
    /**
     * Each language falls back to the *other*, never to itself.
     *
     * A single `fallbackLng: DEFAULT_LANGUAGE` looks right and silently does
     * nothing: when the active language is already the default (Arabic, here),
     * i18next has nowhere to go and renders the raw key path instead of the
     * sentence. `en` falls back to `ar` for the same reason in reverse, so a key
     * added to one catalogue is still readable from the other.
     *
     * `default` covers a language outside the pair, which the browser locale
     * can produce even though this build ships two.
     */
    fallbackLng: { ar: ['en'], en: ['ar'], default: ['ar'] },
    supportedLngs: ['ar', 'en'],
    // A key present in neither catalogue still renders as its path: loud in
    // development, obvious in a screenshot, and never a silent blank. The parity
    // test makes this unreachable in practice; this is the safety net.
    returnNull: false,
    interpolation: {
      // React escapes output already; double-escaping corrupts Arabic text
      // containing quotes or angle brackets.
      escapeValue: false,
    },
    react: {
      useSuspense: false,
    },
  });

  applyLanguage(initialLanguage);
  applyDocumentMeta(instance);
  activeInstance = instance;

  return instance;
}

/** The instance created by `setupI18n`. Throws if called before setup. */
export function getI18n(): I18nInstance {
  if (!activeInstance) {
    throw new Error('i18n is not initialised: call setupI18n() before using translations');
  }
  return activeInstance;
}

/** Switches language and updates the document direction in one step. */
export async function changeLanguage(language: Language): Promise<void> {
  const instance = getI18n();
  await instance.changeLanguage(language);
  applyLanguage(language);
  applyDocumentMeta(instance);
}
