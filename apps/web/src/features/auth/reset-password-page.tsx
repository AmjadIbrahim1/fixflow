import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { PasswordInput, SubmitButton } from './auth-fields';
import { AuthAlert, AuthLayout, AuthNotice, BackToSite, FormError } from './auth-layout';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/primitives';
import { errorMessageKey } from '@/lib/api-errors';
import { authApi } from '@/session/auth-api';

/**
 * Choose a new password from a reset link.
 *
 * The token is the credential here, so the screen has nothing to pre-fill and no
 * way to help beyond validating the new password's shape before spending the
 * link. A weak password is refused by the server *without* spending it, which is
 * why the failure state keeps the form: the person can try again with the same
 * link.
 */
export default function ResetPasswordPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);

  const reset = useMutation({
    mutationFn: (value: string) => authApi.resetPassword(token ?? '', value),
    onSuccess: () => setDone(true),
  });

  if (token === null) {
    return (
      <AuthLayout title={t('auth.resetTitle')} footer={<BackToSite />}>
        <div className="flex flex-col gap-4">
          <AuthAlert tone="error">{t('auth.errors.tokenInvalid')}</AuthAlert>
          <Button asChild variant="secondary">
            <a href="/forgot-password">{t('auth.forgotTitle')}</a>
          </Button>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={t('auth.resetTitle')}
      subtitle={done ? undefined : t('auth.resetBody')}
      footer={<BackToSite />}
    >
      {done ? (
        <div className="flex flex-col gap-4">
          <AuthNotice tone="success">{t('auth.resetDone')}</AuthNotice>
          <Button asChild>
            <a href="/login">{t('auth.signIn')}</a>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (password !== '') reset.mutate(password);
          }}
        >
          <FormError messageKey={reset.error ? errorMessageKey(reset.error) : null} />

          <Field label={t('auth.newPassword')} hint={t('auth.passwordHint')}>
            {(control) => (
              <PasswordInput
                {...control}
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>

          <SubmitButton pending={reset.isPending} className="mt-1">
            {reset.isPending ? t('auth.submitting') : t('auth.resetAction')}
          </SubmitButton>
        </form>
      )}
    </AuthLayout>
  );
}
