import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/primitives';

/**
 * Sign-in screen.
 *
 * The form is present so the layout and the field wiring are reviewable, but it
 * does not pretend to authenticate: the submit is disabled and the note says
 * where authentication lands. A form that silently does nothing on submit is
 * worse than an honest disabled one.
 */
export default function LoginPage() {
  const { t } = useTranslation();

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
          <h1 className="mt-2 text-xl font-semibold text-[var(--color-ink)]">
            {t('auth.loginTitle')}
          </h1>
          <p className="text-sm text-[var(--color-ink-muted)]">{t('auth.loginSubtitle')}</p>
        </div>

        <form className="flex flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
          <Field label={t('auth.email')}>
            {(controlProps) => (
              <Input {...controlProps} type="email" autoComplete="email" disabled />
            )}
          </Field>

          <Field label={t('auth.password')}>
            {(controlProps) => (
              <Input {...controlProps} type="password" autoComplete="current-password" disabled />
            )}
          </Field>

          <Button type="submit" disabled>
            {t('auth.signIn')}
          </Button>

          <p className="text-center text-xs text-[var(--color-ink-subtle)]">
            {t('placeholder.login.note', { phase: 'P3' })}
          </p>
        </form>

        <div className="mt-4 text-center">
          <Button variant="link" size="sm" asChild>
            <a href="/">{t('actions.back')}</a>
          </Button>
        </div>
      </div>
    </div>
  );
}
