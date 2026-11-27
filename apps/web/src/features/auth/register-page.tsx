import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { z } from 'zod';

import { errorMessageKey } from './api-error-message';
import { AuthLayout, BackToSite, FormError } from './auth-layout';
import { useRegister } from './use-session';

import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/primitives';
import { useLanguageStore } from '@/stores/language-store';

const schema = z.object({
  name: z.string().trim().min(1, 'auth.errors.nameRequired').max(120),
  email: z.string().trim().min(1, 'auth.errors.emailRequired').email('auth.errors.emailInvalid'),
  password: z
    .string()
    .min(10, 'auth.errors.passwordTooShort')
    .max(128, 'auth.errors.passwordTooLong'),
});

type RegisterValues = z.infer<typeof schema>;

/**
 * Create an account.
 *
 * Success does **not** sign anyone in: the server refuses a login until the
 * address is confirmed, so the honest next screen is "check your inbox". The
 * email travels in the query string (not a secret) so the resend button on that
 * screen knows where to send.
 */
export default function RegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const language = useLanguageStore((state) => state.language);
  const registerUser = useRegister();

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', email: '', password: '' },
  });

  const onSubmit = handleSubmit(async (values) => {
    registerUser.reset();
    try {
      await registerUser.mutateAsync({ ...values, locale: language });
      await navigate(`/verify-email?sent=1&email=${encodeURIComponent(values.email)}`, {
        replace: true,
      });
    } catch {
      // The banner below reports it; the fields stay filled.
    }
  });

  return (
    <AuthLayout
      title={t('auth.registerTitle')}
      subtitle={t('auth.registerSubtitle')}
      footer={<BackToSite />}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void onSubmit(event);
        }}
        noValidate
      >
        <FormError messageKey={registerUser.error ? errorMessageKey(registerUser.error) : null} />

        <Field
          label={t('auth.name')}
          error={errors.name?.message ? t(errors.name.message) : undefined}
        >
          {(control) => <Input {...control} autoComplete="name" {...register('name')} />}
        </Field>

        <Field
          label={t('auth.email')}
          hint={t('auth.emailHint')}
          error={errors.email?.message ? t(errors.email.message) : undefined}
        >
          {(control) => (
            <Input {...control} type="email" autoComplete="email" {...register('email')} />
          )}
        </Field>

        <Field
          label={t('auth.password')}
          hint={t('auth.passwordHint')}
          error={errors.password?.message ? t(errors.password.message) : undefined}
        >
          {(control) => (
            <Input
              {...control}
              type="password"
              autoComplete="new-password"
              {...register('password')}
            />
          )}
        </Field>

        <Button type="submit" disabled={registerUser.isPending}>
          {registerUser.isPending ? t('auth.submitting') : t('auth.signUp')}
        </Button>
      </form>

      <p className="text-center text-xs text-[var(--color-ink-muted)]">
        {t('auth.haveAccount')}{' '}
        <a className="font-medium underline" href="/login">
          {t('auth.signIn')}
        </a>
      </p>
    </AuthLayout>
  );
}
