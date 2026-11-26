import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

/** 404 page. Reached by any unmatched path, and linked from the error boundary. */
export function NotFoundPage() {
  const { t } = useTranslation();

  return (
    <div className="grid min-h-dvh place-items-center bg-[var(--color-canvas)] p-6">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <p className="numeric text-5xl font-semibold text-[var(--color-ink-subtle)]">404</p>
        <h1 className="text-lg font-semibold text-[var(--color-ink)]">{t('notFound.title')}</h1>
        <p className="text-sm text-[var(--color-ink-muted)]">{t('notFound.body')}</p>
        <Button asChild>
          <a href="/">{t('notFound.backHome')}</a>
        </Button>
      </div>
    </div>
  );
}
