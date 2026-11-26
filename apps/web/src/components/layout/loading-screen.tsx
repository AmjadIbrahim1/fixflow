import { useTranslation } from 'react-i18next';

/** Full-height loading state used while a route chunk resolves. */
export function LoadingScreen() {
  const { t } = useTranslation();

  return (
    <div
      className="grid min-h-dvh place-items-center bg-[var(--color-canvas)]"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3">
        <span
          aria-hidden="true"
          className="size-8 animate-spin rounded-full border-2 border-[var(--color-border-strong)] border-t-[var(--color-primary)]"
        />
        <span className="text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</span>
      </div>
    </div>
  );
}
