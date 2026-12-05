import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useLanguageStore } from '@/stores/language-store';

export interface LanguageSwitcherProps {
  /**
   * Which control the surrounding surface asks for.
   *
   * `ghost` is the app shell's compact icon button, unchanged. `pill` is the
   * landing page's bordered control: it names the language it will switch *to*
   * at every width, and it sits in the page header rather than a toolbar.
   *
   * An explicit variant rather than a `pill` boolean, for the same reason the
   * Button uses named variants: one prop, one meaning, no meaningless pairs.
   */
  appearance?: 'ghost' | 'pill';
}

/**
 * Toggles between Arabic and English.
 *
 * Switching updates i18next and the document `dir` together, and does not
 * reload the page — so a half-filled form keeps its values, which is the case
 * that matters most and the one a reload would destroy.
 *
 * The label always names the *target* language, and the accessible name and
 * title are the same in both appearances: only the chrome changes.
 */
export function LanguageSwitcher({ appearance = 'ghost' }: LanguageSwitcherProps = {}) {
  const { t } = useTranslation();
  const language = useLanguageStore((state) => state.language);
  const setLanguage = useLanguageStore((state) => state.setLanguage);

  const next = language === 'ar' ? 'en' : 'ar';

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        void setLanguage(next);
      }}
      aria-label={`${t('language.label')}: ${t(`language.${language}`)}`}
      title={t(`language.${next}`)}
      className={cn(
        appearance === 'pill' &&
          'h-8 gap-1.5 rounded-full border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-2.5 text-[11px] whitespace-nowrap text-[var(--color-ink-muted)] transition-colors hover:border-[var(--color-primary)]/45 hover:bg-[var(--color-primary-soft)] hover:text-[var(--color-ink)] sm:px-3 sm:text-xs',
      )}
    >
      <Languages aria-hidden="true" />
      {/* The shell hides the name on a narrow screen; the landing pill has room
          for it, and "which language will I get" is the question the control
          answers. */}
      <span className={cn('hidden sm:inline', appearance === 'pill' && 'inline')}>
        {t(`language.${next}`)}
      </span>
    </Button>
  );
}
