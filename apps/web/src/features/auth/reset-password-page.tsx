import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { errorMessageKey } from './api-error-message';
import { authApi } from './auth-api';
import { AuthLayout, BackToSite, FormError } from './auth-layout';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/primitives';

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
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {t('auth.errors.tokenInvalid')}
        </p>
        <Button asChild variant="secondary">
          <a href="/forgot-password">{t('auth.forgotTitle')}</a>
        </Button>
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
        <div className="flex flex-col gap-3">
          <p role="status" className="text-sm text-[var(--color-ink)]">
            {t('auth.resetDone')}
          </p>
          <Button asChild>
            <a href="/login">{t('auth.signIn')}</a>
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (password !== '') reset.mutate(password);
          }}
        >
          <FormError messageKey={reset.error ? errorMessageKey(reset.error) : null} />

          <Field label={t('auth.newPassword')} hint={t('auth.passwordHint')}>
            {(control) => (
              <Input
                {...control}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            )}
          </Field>

          <Button type="submit" disabled={reset.isPending}>
            {reset.isPending ? t('auth.submitting') : t('auth.resetAction')}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
