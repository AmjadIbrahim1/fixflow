import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';

import { AuthLayout } from './auth-layout';
import { useLogout, useMe, useMembership } from './use-session';

import { Button } from '@/components/ui/button';

/**
 * The screen a member sees between asking to join and being approved.
 *
 * It offers exactly two things: the status, and signing out. There is no "create
 * a request" action anywhere on it — a pending member has no tenant context, so a
 * button that led to one would be a dead end dressed up as a feature. A member who
 * belongs nowhere is sent to the join screen instead; a suspended member sees the
 * same status with the truth in the copy.
 */
export default function PendingPage() {
  const { t } = useTranslation();
  const { data: me, isPending: mePending } = useMe();
  const { data: membership, isPending: membershipPending } = useMembership(me !== null);
  const logout = useLogout();

  if (mePending || (me !== null && membershipPending)) return null;
  if (me === null) return <Navigate to="/login?next=%2Fpending" replace />;
  if (membership === undefined) return null;
  if (membership === null) return <Navigate to="/join" replace />;
  if (membership.status === 'active') return <Navigate to="/app" replace />;

  return (
    <AuthLayout
      title={t('auth.pendingTitle')}
      subtitle={membership.status === 'pending' ? t('auth.pendingBody') : t('auth.rejectedBody')}
    >
      <dl className="flex flex-col gap-1 text-sm">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-[var(--color-ink-muted)]">{t('auth.organization')}</dt>
          <dd className="font-medium text-[var(--color-ink)]">{membership.organization.name}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-[var(--color-ink-muted)]">{t('auth.status')}</dt>
          <dd className="font-medium text-[var(--color-ink)]">
            {t(`auth.statuses.${membership.status}`)}
          </dd>
        </div>
      </dl>

      <Button
        variant="secondary"
        disabled={logout.isPending}
        onClick={() => {
          logout.mutate();
        }}
      >
        {t('auth.signOut')}
      </Button>
    </AuthLayout>
  );
}
