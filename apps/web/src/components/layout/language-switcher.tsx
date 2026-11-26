import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useLanguageStore } from '@/stores/language-store';

/**
 * Toggles between Arabic and English.
 *
 * Switching updates i18next and the document `dir` together, and does not
 * reload the page — so a half-filled form keeps its values, which is the case
 * that matters most and the one a reload would destroy.
 */
export function LanguageSwitcher() {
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
    >
      <Languages aria-hidden="true" />
      <span className="hidden sm:inline">{t(`language.${next}`)}</span>
    </Button>
  );
}
