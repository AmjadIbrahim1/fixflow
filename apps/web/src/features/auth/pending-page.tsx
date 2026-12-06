import { Clock, LogOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';

import { AuthLayout } from './auth-layout';

import { Button } from '@/components/ui/button';
import { useLogout, useMe, useMembership } from '@/session/use-session';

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
      <dl className="flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-raised)]/50">
        <div className="flex items-baseline justify-between gap-4 px-4 py-3">
          <dt className="text-xs text-[var(--color-ink-muted)]">{t('auth.organization')}</dt>
          <dd className="min-w-0 truncate text-sm font-medium text-[var(--color-ink)]">
            {membership.organization.name}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 border-t border-[var(--color-border)] px-4 py-3">
          <dt className="text-xs text-[var(--color-ink-muted)]">{t('auth.status')}</dt>
          <dd>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-status-pending-soft)] px-2.5 py-1 text-xs font-medium text-[var(--color-ink)]">
              <Clock aria-hidden="true" className="size-3.5 text-[var(--color-ink-muted)]" />
              <span>{t(`auth.statuses.${membership.status}`)}</span>
            </span>
          </dd>
        </div>
      </dl>

      <Button
        variant="secondary"
        className="gap-2"
        disabled={logout.isPending}
        onClick={() => {
          logout.mutate();
        }}
      >
        <LogOut aria-hidden="true" className="size-4" />
        {t('auth.signOut')}
      </Button>
    </AuthLayout>
  );
}
