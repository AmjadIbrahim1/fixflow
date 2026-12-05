import { useMutation, useQuery } from '@tanstack/react-query';
import { User } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import { AuthInput, PasswordInput, SubmitButton } from './auth-fields';
import { AuthLayout, FormError } from './auth-layout';
import { invitationApi } from './invitation-api';

import { Field } from '@/components/ui/primitives';
import { isApiError } from '@/lib/api';
import { errorMessageKey } from '@/lib/api-errors';

interface AcceptForm {
  name: string;
  password: string;
}

/**
 * The page an invitation link opens (P10-T2).
 *
 * Three states, and the order matters:
 *
 *  1. **link unusable** — `410` expired or already used, or `400` unknown. The
 *     message says which, because "ask for a new invitation" and "you already
 *     joined" are different next steps.
 *  2. **existing account** — no password form. The invitation proves the address,
 *     not a new credential; the person signs in with the password they have.
 *  3. **new address** — the form, because accepting has to create the account.
 *
 * There is no auto-login: the API returns no session, so the success panel sends
 * the person to `/login` where their new (or existing) password works.
 */
export default function AcceptInvitationPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';

  const preview = useQuery({
    queryKey: ['invitation', token],
    enabled: token.length > 0,
    retry: false,
    queryFn: () => invitationApi.preview(token),
  });

  const accept = useMutation({ mutationFn: invitationApi.accept });
  const form = useForm<AcceptForm>({ defaultValues: { name: '', password: '' } });

  const submit = form.handleSubmit(async (values) => {
    try {
      await accept.mutateAsync({ token, name: values.name, password: values.password });
    } catch {
      // The mutation's error state renders below; nothing to do here.
    }
  });

  if (token.length === 0) {
    return (
      <AuthLayout title={t('auth.invitation.invalidTitle')} subtitle={t('auth.invitation.invalid')}>
        <Link className="text-sm font-medium text-[var(--color-primary)]" to="/login">
          {t('auth.invitation.backToLogin')}
        </Link>
      </AuthLayout>
    );
  }

  if (preview.isPending) {
    return (
      <AuthLayout title={t('auth.invitation.title')} subtitle={t('auth.invitation.loading')}>
        <div className="h-24 animate-pulse rounded-md bg-[var(--color-surface-raised)]" />
      </AuthLayout>
    );
  }

  if (preview.isError) {
    return (
      <AuthLayout
        title={t('auth.invitation.invalidTitle')}
        subtitle={t(errorMessageKey(preview.error))}
      >
        <Link className="text-sm font-medium text-[var(--color-primary)]" to="/login">
          {t('auth.invitation.backToLogin')}
        </Link>
      </AuthLayout>
    );
  }

  if (accept.isSuccess) {
    return (
      <AuthLayout
        title={t('auth.invitation.acceptedTitle')}
        subtitle={t('auth.invitation.accepted', { organization: preview.data.organization.name })}
      >
        <Link className="text-sm font-medium text-[var(--color-primary)]" to="/login">
          {t('auth.invitation.signIn')}
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={t('auth.invitation.title')}
      subtitle={t('auth.invitation.subtitle', {
        organization: preview.data.organization.name,
        email: preview.data.email,
      })}
    >
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <FormError messageKey={accept.error ? errorMessageKey(accept.error) : null} />

        {preview.data.hasAccount ? (
          <p className="text-sm text-[var(--color-ink-muted)]">{t('auth.invitation.existing')}</p>
        ) : (
          <>
            <Field label={t('auth.invitation.name')}>
              {(control) => (
                <AuthInput
                  {...control}
                  icon={User}
                  autoComplete="name"
                  {...form.register('name')}
                />
              )}
            </Field>
            <Field label={t('auth.invitation.password')}>
              {(control) => (
                <PasswordInput
                  {...control}
                  autoComplete="new-password"
                  {...form.register('password')}
                />
              )}
            </Field>
          </>
        )}

        <SubmitButton pending={accept.isPending}>{t('auth.invitation.accept')}</SubmitButton>

        {isApiError(accept.error) && accept.error.code === 'SINGLE_MEMBERSHIP' ? (
          <p className="text-sm text-[var(--color-ink-muted)]">{t('auth.invitation.otherOrg')}</p>
        ) : null}
      </form>
    </AuthLayout>
  );
}
