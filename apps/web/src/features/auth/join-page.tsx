import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate } from 'react-router';

import { AuthInput } from './auth-fields';
import { AuthLayout, BackToSite, FormError } from './auth-layout';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/primitives';
import { errorMessageKey } from '@/lib/api-errors';
import { clearDraft, readDraft, saveDraft } from '@/lib/form-draft';
import { authApi, type OrganizationSummary } from '@/session/auth-api';
import { useLogout, useMe, useMembership } from '@/session/use-session';

interface JoinDraft {
  query: string;
  orgName: string;
  orgSlug: string;
}

const DRAFT_KEY = 'join-organization';

/**
 * Find your organization, or start one.
 *
 * Two paths, both real: a resident searches the public directory and asks to join
 * (a manager then approves), or a manager creates the tenant and becomes its
 * administrator. Somebody has to be able to create the first one, and this is
 * where a freshly verified user lands.
 *
 * The three fields are drafted to `localStorage` (edgeCases Q6): if the session
 * expires mid-form, signing back in returns here with the values intact.
 */
export default function JoinPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me, isPending: mePending } = useMe();
  const { data: membership, isPending: membershipPending } = useMembership(me !== null);
  const logout = useLogout();

  const draft = readDraft<JoinDraft>(DRAFT_KEY);
  const [query, setQuery] = useState(draft?.query ?? '');
  const [orgName, setOrgName] = useState(draft?.orgName ?? '');
  const [orgSlug, setOrgSlug] = useState(draft?.orgSlug ?? '');
  const [results, setResults] = useState<OrganizationSummary[] | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    saveDraft(DRAFT_KEY, { query, orgName, orgSlug });
  }, [query, orgName, orgSlug]);

  const search = useMutation({
    mutationFn: (value: string) => authApi.searchOrganizations(value),
    onSuccess: (data) => setResults(data.results),
  });

  const join = useMutation({
    mutationFn: (organizationId: string) => authApi.joinOrganization(organizationId),
    onSuccess: () => {
      setSent(true);
      clearDraft(DRAFT_KEY);
    },
  });

  const create = useMutation({
    mutationFn: () => authApi.createOrganization({ name: orgName.trim(), slug: orgSlug.trim() }),
    onSuccess: async () => {
      clearDraft(DRAFT_KEY);
      // The session now belongs to a tenant, so both cached answers are stale.
      await queryClient.invalidateQueries();
      await navigate('/app', { replace: true });
    },
  });

  if (mePending || (me !== null && membershipPending)) return null;
  if (me === null) return <Navigate to="/login?next=%2Fjoin" replace />;
  if (membership === undefined) return null;
  if (membership !== null && membership.status === 'active') {
    return <Navigate to="/app" replace />;
  }
  if (membership !== null) return <Navigate to="/pending" replace />;

  return (
    <AuthLayout
      title={t('auth.joinTitle')}
      subtitle={t('auth.joinBody')}
      footer={
        <Button
          variant="link"
          size="sm"
          disabled={logout.isPending}
          onClick={() => {
            logout.mutate();
          }}
        >
          {t('auth.signOut')}
        </Button>
      }
    >
      {sent ? (
        <p role="status" className="text-sm text-[var(--color-ink)]">
          {t('auth.joinSent')}
        </p>
      ) : (
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (query.trim().length >= 2) search.mutate(query.trim());
          }}
        >
          <FormError messageKey={search.error ? errorMessageKey(search.error) : null} />

          <Field label={t('auth.joinSearchLabel')}>
            {(control) => (
              <AuthInput
                {...control}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
          </Field>

          <Button type="submit" variant="secondary" disabled={search.isPending}>
            {t('auth.joinSearchAction')}
          </Button>

          {results !== null && results.length === 0 ? (
            <p role="status" className="text-xs text-[var(--color-ink-muted)]">
              {t('auth.joinSearchEmpty')}
            </p>
          ) : null}

          {results !== null && results.length > 0 ? (
            <ul className="flex flex-col divide-y divide-[var(--color-border)]">
              {results.map((organization) => (
                <li key={organization.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="text-sm text-[var(--color-ink)]">{organization.name}</span>
                  <Button
                    size="sm"
                    disabled={join.isPending}
                    onClick={() => {
                      join.mutate(organization.id);
                    }}
                  >
                    {t('auth.joinAction')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </form>
      )}

      <div className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-4">
        <h2 className="text-sm font-semibold text-[var(--color-ink)]">
          {t('auth.joinCreateTitle')}
        </h2>

        <FormError messageKey={create.error ? errorMessageKey(create.error) : null} />

        <Field label={t('auth.orgName')}>
          {(control) => (
            <AuthInput
              {...control}
              value={orgName}
              onChange={(event) => setOrgName(event.target.value)}
            />
          )}
        </Field>

        <Field label={t('auth.orgSlug')} hint={t('auth.orgSlugHint')}>
          {(control) => (
            <AuthInput
              {...control}
              dir="ltr"
              value={orgSlug}
              onChange={(event) => setOrgSlug(event.target.value)}
            />
          )}
        </Field>

        <Button
          type="button"
          disabled={create.isPending || orgName.trim() === '' || orgSlug.trim() === ''}
          onClick={() => {
            create.mutate();
          }}
        >
          {create.isPending ? t('auth.submitting') : t('auth.createOrganization')}
        </Button>
      </div>

      <BackToSite />
    </AuthLayout>
  );
}
