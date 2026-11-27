import { useTranslation } from 'react-i18next';

import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';

/**
 * The shell every unauthenticated screen shares.
 *
 * One layout, so the sign-in, registration, recovery, and join screens do not
 * each invent a card, a heading size, and a max width. The brand mark is
 * decorative and hidden from assistive technology — the `<h1>` is the name that
 * matters.
 */
export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: string | undefined;
  children: ReactNode;
  footer?: ReactNode | undefined;
}) {
  return (
    <div className="grid min-h-dvh place-items-center bg-[var(--color-canvas)] p-6">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-1 text-center">
          <span
            aria-hidden="true"
            className="grid size-10 place-items-center rounded-lg bg-[var(--color-primary)] text-sm font-bold text-[var(--color-primary-ink)]"
          >
            FF
          </span>
          <h1 className="mt-2 text-xl font-semibold text-[var(--color-ink)]">{title}</h1>
          {subtitle ? <p className="text-sm text-[var(--color-ink-muted)]">{subtitle}</p> : null}
        </div>

        <div className="flex flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
          {children}
        </div>

        {footer ? <div className="mt-4 text-center">{footer}</div> : null}
      </div>
    </div>
  );
}

/**
 * A form-level failure.
 *
 * `role="alert"` rather than a styled paragraph: a failed sign-in is exactly the
 * kind of asynchronous change a screen-reader user must be told about. The text
 * is always a translated key, never the server's prose.
 */
export function FormError({ messageKey }: { messageKey: string | null }) {
  const { t } = useTranslation();
  if (messageKey === null) return null;

  return (
    <p
      role="alert"
      className="rounded-md border border-[var(--color-danger)] bg-[var(--color-status-rejected-soft,#fee)]/40 px-3 py-2 text-sm text-[var(--color-danger)]"
    >
      {t(messageKey)}
    </p>
  );
}

/** The back-to-site link, identical on every auth screen. */
export function BackToSite() {
  const { t } = useTranslation();
  return (
    <Button variant="link" size="sm" asChild>
      <a href="/">{t('actions.back')}</a>
    </Button>
  );
}
