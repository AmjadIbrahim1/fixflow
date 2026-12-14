import { zodResolver } from '@hookform/resolvers/zod';
import { Mail } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';

import { AuthInput, PasswordInput, SubmitButton } from './auth-fields';
import { AuthLayout, AuthNotice, BackToSite, FormError } from './auth-layout';
import { DemoAccounts } from './demo-accounts';

import { Field } from '@/components/ui/primitives';
import { errorMessageKey } from '@/lib/api-errors';
import { useSessionState } from '@/session/session-context';
import { useLogin } from '@/session/use-session';

/**
 * Sign in.
 *
 * On success the user goes to `?next=` when the guard sent them here, otherwise
 * to the app. `replace` keeps the sign-in page out of history: pressing Back
 * after signing in must not land on a form that says "sign in" again.
 */
const schema = z.object({
  email: z.string().trim().min(1, 'auth.errors.emailRequired').email('auth.errors.emailInvalid'),
  password: z.string().min(1, 'auth.errors.passwordRequired'),
});

type LoginValues = z.infer<typeof schema>;

function safeNextPath(requested: string | null): string {
  // Same-origin absolute paths only: `//evil.example` would otherwise become an
  // open redirect after a real sign-in.
  return requested !== null && requested.startsWith('/') && !requested.startsWith('//')
    ? requested
    : '/app';
}

export default function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const login = useLogin();
  const session = useSessionState();

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    login.reset();
    try {
      await login.mutateAsync(values);
      await navigate(safeNextPath(params.get('next')), { replace: true });
    } catch {
      // The mutation's error drives the banner; the form stays filled.
    }
  });

  /**
   * A signed-in person who reaches `/login` is sent to the place the guard would
   * have taken them, rather than being offered a second sign-in. Rendering the form
   * here was the other half of the "still signed in, still asked to sign in"
   * defect: the link on the landing page led to a working login screen.
   */
  if (session.status === 'authenticated') {
    return <Navigate to={safeNextPath(params.get('next'))} replace />;
  }

  return (
    <AuthLayout
      title={t('auth.loginTitle')}
      subtitle={t('auth.loginSubtitle')}
      footer={<BackToSite />}
    >
      {/* Two seeded accounts, on a demo deployment only: the visitor cannot guess
          an address that exists, and the form is one click away from filled. */}
      <DemoAccounts
        onUse={(email, password) => {
          setValue('email', email, { shouldValidate: true });
          setValue('password', password, { shouldValidate: true });
        }}
      />

      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          void onSubmit(event);
        }}
        noValidate
      >
        <FormError messageKey={login.error ? errorMessageKey(login.error) : null} />

        {/* A demo sign-up creates a ready account and lands here (P13-T12), so
            this is the only confirmation the person ever sees. */}
        {params.get('created') === '1' && login.error === null ? (
          <AuthNotice tone="success">{t('auth.accountCreated')}</AuthNotice>
        ) : null}

        <Field
          label={t('auth.email')}
          error={errors.email?.message ? t(errors.email.message) : undefined}
        >
          {(control) => (
            <AuthInput
              {...control}
              icon={Mail}
              type="email"
              autoComplete="email"
              {...register('email')}
            />
          )}
        </Field>

        <Field
          label={t('auth.password')}
          labelAction={
            <a
              href="/forgot-password"
              className="rounded-sm text-xs font-medium text-[var(--color-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
            >
              {t('auth.forgotPassword')}
            </a>
          }
          error={errors.password?.message ? t(errors.password.message) : undefined}
        >
          {(control) => (
            <PasswordInput {...control} autoComplete="current-password" {...register('password')} />
          )}
        </Field>

        <SubmitButton pending={isSubmitting || login.isPending} className="mt-1">
          {login.isPending ? t('auth.submitting') : t('auth.signIn')}
        </SubmitButton>
      </form>

      <p className="text-center text-xs text-[var(--color-ink-muted)]">
        {t('auth.noAccount')}{' '}
        <a
          className="rounded-sm font-medium text-[var(--color-primary)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
          href="/register"
        >
          {t('auth.signUp')}
        </a>
      </p>
    </AuthLayout>
  );
}
