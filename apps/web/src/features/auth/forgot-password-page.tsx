import { useMutation } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AuthInput, SubmitButton } from './auth-fields';
import { AuthLayout, AuthNotice, BackToSite, FormError } from './auth-layout';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/primitives';
import { errorMessageKey } from '@/lib/api-errors';
import { authApi } from '@/session/auth-api';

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
        <div className="flex flex-col gap-4">
          <AuthNotice tone="success">{t('auth.forgotSent')}</AuthNotice>
          <Button asChild variant="secondary">
            <a href="/login">{t('auth.signIn')}</a>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim() !== '') forgot.mutate(email.trim());
          }}
        >
          <FormError messageKey={forgot.error ? errorMessageKey(forgot.error) : null} />

          <Field label={t('auth.email')}>
            {(control) => (
              <AuthInput
                {...control}
                icon={Mail}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>

          <SubmitButton pending={forgot.isPending} className="mt-1">
            {forgot.isPending ? t('auth.submitting') : t('auth.sendResetLink')}
          </SubmitButton>
        </form>
      )}
    </AuthLayout>
  );
}
