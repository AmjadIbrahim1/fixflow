import { User } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

/**
 * User menu.
 *
 * Renders a sign-in affordance until authentication lands in P3. Deliberately
 * not a disabled avatar with a fake name: a placeholder identity in the header
 * is the kind of thing that ships to production by accident, and a real
 * sign-in link is honest about the current state.
 */
export function UserMenu() {
  const { t } = useTranslation();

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
