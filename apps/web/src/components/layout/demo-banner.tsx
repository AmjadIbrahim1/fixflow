import { Info, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDemoStatus } from '@/session/use-session';

/**
 * The strip that tells a visitor what this deployment is and why no email arrives.
 *
 * **It reads the server, never the build.** `useDemoStatus` asks the API whether
 * this deployment is a demo; a banner rendered from an env baked at build time
 * would announce a limitation on a real customer's workspace the moment the flag
 * drifted, and stay silent on the one deployment that needed it. The query is
 * `staleTime: Infinity` and `retry: false`, so the answer costs one request per
 * session and a network blip does not produce a retry loop in the header.
 *
 * **Silent until the answer arrives.** Nothing is rendered while the query is
 * pending: a banner that flashes on every page load is worse than no banner, and
 * an app user would watch it appear and then vanish. `demoMode: false` and a
 * failed request are the same outcome — no banner.
 *
 * **Dismissal lasts the session, not forever.** The notice is genuinely useful to
 * a first-time visitor and noise to someone on their fourth screen. `sessionStorage`
 * is the right lifetime: it comes back in a new tab or tomorrow, which is when the
 * question ("why no email?") is likely to be asked again, and it never needs a
 * server-side preference for something this small.
 *
 * Layout uses logical utilities (`ms-`, `border-b`, `start`) so the strip mirrors
 * itself in Arabic without a second component.
 */
const DISMISSED_KEY = 'fixflow.demo-banner.dismissed';

export function DemoBanner() {
  const { t } = useTranslation();
  const demo = useDemoStatus();
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(DISMISSED_KEY) === '1';
    } catch {
      // A blocked storage API is not a reason to lose the notice.
      return false;
    }
  });

  if (demo.data?.demoMode !== true || dismissed) return null;

  const dismiss = (): void => {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // Private mode: dismissing still collapses it for this page.
    }
  };

  return (
    <div
      role="note"
      aria-label={t('demo.banner.label')}
      data-testid="demo-banner"
      className="border-b border-[var(--color-border)] bg-[var(--color-surface-muted)] print:hidden"
    >
      <div className="mx-auto flex w-full max-w-[1400px] items-start gap-2.5 px-4 py-2 sm:px-6">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--color-primary)]" />
        <p className="min-w-0 flex-1 text-start text-xs leading-relaxed text-[var(--color-ink-muted)]">
          <span className="me-1.5 font-semibold text-[var(--color-ink)]">
            {t('demo.banner.title')}
          </span>
          {t('demo.banner.body')}
        </p>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('demo.banner.dismiss')}
          data-testid="demo-banner-dismiss"
          className="ms-1 grid size-6 shrink-0 place-items-center rounded-md text-[var(--color-ink-muted)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-focus)]"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
