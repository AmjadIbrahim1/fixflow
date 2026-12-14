import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useDemoStatus } from '@/session/use-session';

/**
 * The two seeded accounts, offered on the sign-in screen.
 *
 * A visitor has no way to guess an address that exists inside the demo tenant,
 * and the point of this build is the workspace behind the form — so the screen
 * names two real accounts (the organization's creator and one of its members,
 * both from `pnpm demo:seed`) and fills the form with the chosen one.
 *
 * The password is printed rather than hinted at because it is the published
 * demo value; that is only acceptable on a deployment the server itself calls
 * a demo, which is why the block reads `/demo/status` and renders nothing when
 * the answer is no. A real installation never advertises a credential.
 */
const DEMO_PASSWORD = 'FixFlow!Demo2026';

const DEMO_ACCOUNTS = [
  { email: 'owner@acme.example.com', roleKey: 'auth.demo.ownerRole' },
  { email: 'pm@acme.example.com', roleKey: 'auth.demo.memberRole' },
] as const;

export function DemoAccounts({ onUse }: { onUse: (email: string, password: string) => void }) {
  const { t } = useTranslation();
  const demo = useDemoStatus();

  if (demo.data?.demoMode !== true) return null;

  return (
    <section
      data-testid="demo-accounts"
      aria-labelledby="demo-accounts-title"
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-4 text-start"
    >
      <h2
        id="demo-accounts-title"
        className="flex items-center gap-2 text-sm font-semibold text-[var(--color-ink)]"
      >
        <Info aria-hidden="true" className="size-4 shrink-0 text-[var(--color-info)]" />
        {t('auth.demo.title')}
      </h2>

      <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-ink-muted)]">
        {t('auth.demo.body')}
      </p>

      <ul className="mt-3 flex flex-col gap-2">
        {DEMO_ACCOUNTS.map((account) => (
          <li
            key={account.email}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2"
          >
            <span className="flex min-w-0 flex-col">
              <span className="text-[11px] font-medium text-[var(--color-ink-muted)]">
                {t(account.roleKey)}
              </span>
              <span dir="ltr" className="truncate font-mono text-xs text-[var(--color-ink)]">
                {account.email}
              </span>
            </span>

            <button
              type="button"
              aria-label={t('auth.demo.useLabel', { email: account.email })}
              onClick={() => {
                onUse(account.email, DEMO_PASSWORD);
              }}
              className="rounded-md border border-[var(--color-border)] px-2.5 py-1 text-xs font-medium text-[var(--color-primary)] transition-colors hover:border-[var(--color-primary)] hover:bg-[var(--color-primary)]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
            >
              {t('auth.demo.use')}
            </button>
          </li>
        ))}
      </ul>

      <p className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-ink-muted)]">
        <span>{t('auth.demo.passwordLabel')}</span>
        <code
          dir="ltr"
          className="rounded bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-ink)]"
        >
          {DEMO_PASSWORD}
        </code>
      </p>
    </section>
  );
}
