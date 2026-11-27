import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errorMessageKey } from './api-error-message';
import { authApi } from './auth-api';
import { AuthLayout, BackToSite, FormError } from './auth-layout';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/primitives';

/**
 * "Forgot my password".
 *
 * The success message is identical whether the address exists or not, because the
 * endpoint is deliberately opaque (edgeCases Q5). Showing a different screen for
 * an unknown address would turn this form into an account-existence oracle — so
 * the UI must not "helpfully" say "no such account" either.
 */
export default function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);

  const forgot = useMutation({
    mutationFn: (address: string) => authApi.forgotPassword(address),
    onSuccess: () => setSent(true),
  });

  return (
    <AuthLayout
      title={t('auth.forgotTitle')}
      subtitle={t('auth.forgotBody')}
      footer={<BackToSite />}
    >
      {sent ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="text-sm text-[var(--color-ink)]">
            {t('auth.forgotSent')}
          </p>
          <Button asChild variant="secondary">
            <a href="/login">{t('auth.signIn')}</a>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim() !== '') forgot.mutate(email.trim());
          }}
        >
          <FormError messageKey={forgot.error ? errorMessageKey(forgot.error) : null} />

          <Field label={t('auth.email')}>
            {(control) => (
              <Input
                {...control}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>

          <Button type="submit" disabled={forgot.isPending}>
            {forgot.isPending ? t('auth.submitting') : t('auth.sendResetLink')}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
