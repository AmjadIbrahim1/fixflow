/**
 * Pre-paint theme, language, and direction bootstrap.
 *
 * This runs as a parser-blocking script in <head>, before first paint and before
 * the React bundle, so the first frame is already in the stored theme and the
 * correct direction. Doing it in React would show a flash of the other theme;
 * doing it inline would force a `script-src` hash or `'unsafe-inline'` into the
 * Content-Security-Policy, so it lives in its own same-origin file instead
 * (P13-T18, F2).
 *
 * It mirrors `src/lib/theme.ts` and `src/lib/direction.ts` exactly — a different
 * rule here paints one frame and then flips, which is worse than either answer
 * alone. Junk values fall back the same way the runtime does.
 */
(function () {
  try {
    var stored = localStorage.getItem('ff-theme');
    if (stored !== 'light' && stored !== 'dark' && stored !== 'system') {
      stored = 'system';
    }
    var dark =
      stored === 'dark' ||
      (stored === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';

    // `ar-EG` must paint RTL like `ar`: the runtime clamps to the base subtag.
    var lang = (localStorage.getItem('ff-lang') || 'ar').toLowerCase().split('-')[0];
    if (lang !== 'ar' && lang !== 'en') lang = 'ar';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  } catch (error) {
    /* localStorage can throw in private mode; defaults are already set. */
  }
})();
