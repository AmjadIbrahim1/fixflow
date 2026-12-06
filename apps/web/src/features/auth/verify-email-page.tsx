import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Mail } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { AuthInput, SubmitButton } from './auth-fields';
import { AuthLayout, AuthNotice, BackToSite, FormError } from './auth-layout';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/primitives';
import { errorMessageKey } from '@/lib/api-errors';
import { authApi } from '@/session/auth-api';

/**
 * Email confirmation, in three states: waiting for a click, confirming it, and
 * reporting the outcome.
 *
 * The token comes from the query string because that is how it arrives from an
 * inbox. The attempt runs once on mount — a user who reloads a confirmed link
 * gets `TOKEN_USED`, which is the truthful answer and is shown as "this link is
 * used", with the way out (request a new one) next to it.
 */
export default function VerifyEmailPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const token = params.get('token');
  const email = params.get('email');

  const [outcome, setOutcome] = useState<'idle' | 'verifying' | 'verified' | 'failed'>(
    token === null ? 'idle' : 'verifying',
  );
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const [resendNote, setResendNote] = useState<string | null>(null);

  const verify = useMutation({
    mutationFn: (value: string) => authApi.verifyEmail(value),
    onSuccess: async () => {
      setOutcome('verified');
      // The address is now confirmed, so the next sign-in must not be refused by
      // a cached "not verified" answer.
      await queryClient.invalidateQueries();
    },
    onError: (error) => {
      setOutcome('failed');
      setFailureKey(errorMessageKey(error));
    },
  });

  // Once, on mount: a verification link is a single action, and re-running it on
  // every re-render would spend it twice. A ref rather than state, because this
  // must not cause a second render of its own.
  const started = useRef(false);
  useEffect(() => {
    if (token === null || started.current) return;
    started.current = true;
    verify.mutate(token);
  }, [token, verify]);

  const resend = useMutation({
    mutationFn: (address: string) => authApi.resendVerification(address),
    onSuccess: () => setResendNote('auth.resent'),
    onError: (error) => setResendNote(errorMessageKey(error)),
  });

  const [address, setAddress] = useState(email ?? '');

  return (
    <AuthLayout
      title={t('auth.verifyTitle')}
      subtitle={outcome === 'verified' ? undefined : t('auth.verifySubtitle')}
      footer={<BackToSite />}
    >
      <div className="flex flex-col gap-4">
        {outcome === 'verifying' ? <AuthNotice>{t('auth.verifying')}</AuthNotice> : null}

        {outcome === 'verified' ? (
          <div className="flex flex-col gap-4">
            <AuthNotice tone="success">{t('auth.verified')}</AuthNotice>
            <Button asChild>
              <a href="/login">{t('auth.signIn')}</a>
            </Button>
          </div>
        ) : null}

        {outcome === 'failed' ? <FormError messageKey={failureKey} /> : null}

        {outcome === 'idle' ? (
          <AuthNotice>
            {email ? t('auth.registerSentBody', { email }) : t('auth.verifySubtitle')}
          </AuthNotice>
        ) : null}

        {outcome !== 'verified' ? (
          <form
            className="flex flex-col gap-4 border-t border-[var(--color-border)] pt-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (address.trim() !== '') resend.mutate(address.trim());
            }}
          >
            <Field label={t('auth.email')}>
              {(control) => (
                <AuthInput
                  {...control}
                  icon={Mail}
                  type="email"
                  autoComplete="email"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                />
              )}
            </Field>

            <SubmitButton variant="secondary" pending={resend.isPending}>
              {t('auth.resend')}
            </SubmitButton>

            {resendNote !== null ? (
              <p role="status" className="text-xs text-[var(--color-ink-muted)]">
                {t(resendNote)}
              </p>
            ) : null}
          </form>
        ) : null}
      </div>
    </AuthLayout>
  );
}
