import { useTranslation } from 'react-i18next';
import { Navigate, useLocation } from 'react-router';

import type { ReactNode } from 'react';

import { LoadingScreen } from '@/components/layout/loading-screen';
import { useMe, useMembership } from '@/session/use-session';

/**
 * The app boundary.
 *
 * Three refusals, in the order a person meets them:
 *
 *   - no session          → `/login?next=<where they were going>`
 *   - no membership       → `/join` (they can still create or ask)
 *   - not an active member → `/pending` (status, and a way to sign out)
 *
 * The redirect is not security. Every protected read is refused by the API on its
 * own; this exists so a person is not shown an empty dashboard with a 401 under
 * it.
 */
export function RequireActiveMembership({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const location = useLocation();
  const { data: me, isPending: mePending, isError } = useMe();
  const { data: membership, isPending: membershipPending } = useMembership(me !== null);

  if (mePending || (me !== null && membershipPending)) return <LoadingScreen />;

  if (isError) {
    // A failed `/auth/me` is not "signed out": showing the sign-in form would hide
    // an outage and invite people to retype a password into a broken app.
    return (
      <div className="grid min-h-dvh place-items-center p-6">
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {t('auth.errors.generic')}
        </p>
      </div>
    );
  }

  if (me === null || me === undefined) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  if (membership === undefined) return <LoadingScreen />;
  if (membership === null) return <Navigate to="/join" replace />;
  if (membership.status !== 'active') return <Navigate to="/pending" replace />;

  return <>{children}</>;
}
