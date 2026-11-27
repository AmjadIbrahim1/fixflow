import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';

import { errorMessageKey } from './api-error-message';
import { AuthLayout, BackToSite, FormError } from './auth-layout';
import { useLogin } from './use-session';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/primitives';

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

  const {
    register,
    handleSubmit,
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

  return (
    <AuthLayout
      title={t('auth.loginTitle')}
      subtitle={t('auth.loginSubtitle')}
      footer={<BackToSite />}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void onSubmit(event);
        }}
        noValidate
      >
        <FormError messageKey={login.error ? errorMessageKey(login.error) : null} />

        <Field
          label={t('auth.email')}
          error={errors.email?.message ? t(errors.email.message) : undefined}
        >
          {(control) => (
            <Input {...control} type="email" autoComplete="email" {...register('email')} />
          )}
        </Field>

        <Field
          label={t('auth.password')}
          error={errors.password?.message ? t(errors.password.message) : undefined}
        >
          {(control) => (
            <Input
              {...control}
              type="password"
              autoComplete="current-password"
              {...register('password')}
            />
          )}
        </Field>

        <Button type="submit" disabled={isSubmitting || login.isPending}>
          {login.isPending ? t('auth.submitting') : t('auth.signIn')}
        </Button>
      </form>

      <div className="flex flex-col items-center gap-1 text-xs text-[var(--color-ink-muted)]">
        <a className="underline" href="/forgot-password">
          {t('auth.forgotPassword')}
        </a>
        <p>
          {t('auth.noAccount')}{' '}
          <a className="font-medium underline" href="/register">
            {t('auth.signUp')}
          </a>
        </p>
      </div>
    </AuthLayout>
  );
}
