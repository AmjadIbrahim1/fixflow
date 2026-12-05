import { User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { LanguageSwitcher } from './language-switcher';
import { ThemeToggle } from './theme-toggle';

import { Button } from '@/components/ui/button';
import { useSessionState } from '@/features/auth/session-context';
import { cn } from '@/lib/cn';

/**
 * The header a visitor meets — the landing page and every authentication screen.
 *
 * One component rather than one per screen: the brand, the language switch, the
 * theme switch, and the account entry are the same things wherever a visitor is,
 * and a sign-in screen that dropped them stranded the person on a page with no way
 * back and no way to change the language they were reading.
 *
 * **It reads the session, because "sign in" is a lie to someone who already did.**
 * Before this, a signed-in person returning to the landing page saw the same
 * "تسجيل الدخول" button as a stranger — and pressing it opened the sign-in form
 * again. The account entry is now the person's name, linking to their workspace;
 * the anonymous state is unchanged. While the answer is still loading it renders a
 * quiet placeholder rather than the wrong one, so the button never flips under the
 * cursor.
 *
 * It still reads **no tenant**: which organization the person is acting in is the
 * shell's job, and a landing page has no business asking.
 */
export function PublicHeader({
  position = 'sticky',
  container = 'default',
}: {
  position?: 'static' | 'sticky';
  /**
   * Which content width the header aligns to.
   *
   * The landing page is full-bleed and uses `max-w-7xl`; the authentication
   * screens keep the narrower card column. One header, two widths, and the
   * landing's rules line up with the bands underneath it.
   */
  container?: 'default' | 'wide';
}) {
  const { t } = useTranslation();
  const session = useSessionState();

  const frame = container === 'wide' ? 'max-w-7xl px-4 sm:px-6 lg:px-10' : 'max-w-6xl px-5 sm:px-8';

  return (
    <header
      className={cn(
        'z-30 border-b border-[var(--color-border)] bg-[var(--color-canvas)]/85 backdrop-blur-md',
        position === 'sticky' && 'sticky top-0',
      )}
    >
      <div className={cn('mx-auto flex w-full items-center gap-3 py-4', frame)}>
        {/* The wordmark is the way home in both directions: pressing the logo is
            the first thing a visitor tries, and it has to land somewhere real. */}
        <Link
          to="/"
          className="group flex min-w-0 shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--color-focus)]"
        >
          {/* The product mark (logo.png). Decorative: the wordmark beside it is
              the accessible name of the link. */}
          <img
            src="/brand/fixflow-logo.png"
            alt=""
            width={32}
            height={32}
            className="size-8 shrink-0 rounded-lg object-cover shadow-[0_10px_24px_-14px_oklch(0.55_0.2_260/0.9)] ring-1 ring-white/10"
          />
          <span className="truncate text-sm font-semibold tracking-tight transition-colors group-hover:text-[var(--color-primary)]">
            {t('app.name')}
          </span>
        </Link>

        <div className="ms-auto flex items-center gap-1.5 sm:gap-2">
          <LanguageSwitcher appearance="pill" />
          <ThemeToggle />

          {session.status === 'authenticated' ? (
            // The person's own name, which is also the link back into their
            // workspace. Its label is the name itself, so a screen reader hears
            // "منى عبد الرحمن" rather than a generic "account".
            <Button variant="ghost" size="sm" asChild className="ms-1 max-w-32 sm:max-w-40">
              <Link to="/app" className="gap-1.5">
                <User aria-hidden="true" />
                <span className="truncate">{session.user.name}</span>
              </Link>
            </Button>
          ) : session.status === 'loading' ? (
            // Same footprint as the button it becomes: a permanent layout that
            // does not jump when the session answers.
            <span
              aria-hidden="true"
              className="ms-1 inline-flex h-8 w-24 items-center rounded-md bg-[var(--color-surface-raised)] sm:w-28"
            />
          ) : (
            <Button variant="ghost" size="sm" asChild className="ms-1">
              <Link to="/login">{t('auth.signIn')}</Link>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
