import { LogOut, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useLogout, useMe } from '@/features/auth/use-session';

/**
 * Who you are, and the way out.
 *
 * Two honest states, no third: a signed-in user sees their own name and a working
 * sign-out, and an anonymous visitor sees a link to the sign-in screen. A
 * placeholder identity in the header is the kind of thing that ships by accident,
 * so there is no "Guest" variant — the query decides which of the two renders.
 */
export function UserMenu() {
  const { t } = useTranslation();
  const { data: me } = useMe();
  const logout = useLogout();

  if (me === null || me === undefined) {
    return (
      <Button variant="ghost" size="sm" asChild>
        {/* The visible label is hidden below `sm`, so an explicit aria-label keeps
            the link named for screen readers and on narrow viewports. */}
        <a href="/login" aria-label={t('auth.signIn')}>
          <User aria-hidden="true" />
          <span className="hidden sm:inline" aria-hidden="true">
            {t('auth.signIn')}
          </span>
        </a>
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <span className="hidden max-w-40 truncate text-sm text-[var(--color-ink)] sm:inline">
        {me.name}
      </span>
      <Button
        variant="ghost"
        size="sm"
        aria-label={t('auth.signOut')}
        disabled={logout.isPending}
        onClick={() => {
          logout.mutate();
        }}
      >
        <LogOut aria-hidden="true" />
        <span className="hidden sm:inline" aria-hidden="true">
          {t('auth.signOut')}
        </span>
      </Button>
    </div>
  );
}
