import {
  AlertCircle,
  ArrowLeft,
  CircleCheck,
  FileText,
  Info,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import type { ReactNode } from 'react';

import { PublicHeader } from '@/components/layout/public-header';
import { cn } from '@/lib/cn';

/**
 * The shell every unauthenticated screen shares.
 *
 * One layout, so the sign-in, registration, recovery, and join screens do not
 * each invent a card, a heading size, and a max width.
 *
 * Two regions on a desktop: the form on the inline-start side and a branded
 * panel on the inline-end side. The panel is decorative in the literal sense —
 * it carries the product identity and three sentences about what the product
 * does, never an action — so the page has a place to be *from* without competing
 * with the one thing the person came to do. Below `lg` it disappears and the
 * form centres itself, which is the only honest fallback when half a screen is
 * not available.
 *
 * The header (language, theme, and the way home) is the same component the
 * landing page uses, so the badge is a real product mark rather than a
 * two-letter placeholder.
 */
export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: string | undefined;
  children: ReactNode;
  footer?: ReactNode | undefined;
}) {
  const { t } = useTranslation();

  const points = [
    { icon: CircleCheck, text: t('auth.panel.point1') },
    { icon: Timer, text: t('auth.panel.point2') },
    { icon: FileText, text: t('auth.panel.point3') },
  ];

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--color-canvas)]">
      <PublicHeader />

      <div className="flex flex-1 lg:grid lg:grid-cols-2">
        <div className="flex items-center justify-center px-5 py-10 sm:px-8 lg:px-10 lg:py-14">
          <div className="w-full max-w-[27rem]">
            <div className="mb-6 flex flex-col gap-1.5 text-center lg:text-start">
              <h1 className="text-[1.45rem] leading-8 font-semibold text-[var(--color-ink)]">
                {title}
              </h1>
              {subtitle ? (
                <p className="text-sm leading-relaxed text-[var(--color-ink-muted)]">{subtitle}</p>
              ) : null}
            </div>

            <div className="flex flex-col gap-4 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-[0_28px_70px_-46px_rgb(0_0_0/0.6)] sm:p-8">
              {children}
            </div>

            {footer ? <div className="mt-5 flex justify-center">{footer}</div> : null}
          </div>
        </div>

        {/* The branded half. `overflow-hidden` keeps the glows inside it, and the
            three layers are the only decoration: a navy field, two low-intensity
            blue blooms, and a faint grid — no images, nothing to load. */}
        <aside
          aria-label={t('auth.panel.eyebrow')}
          className="relative hidden overflow-hidden border-s border-[var(--color-border)] lg:flex lg:flex-col lg:justify-between lg:p-10 xl:p-14"
        >
          <div aria-hidden="true" className="absolute inset-0 bg-[#070b16]" />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[radial-gradient(120%_90%_at_82%_-10%,oklch(0.62_0.19_262/0.45),transparent_58%),radial-gradient(90%_80%_at_4%_108%,oklch(0.55_0.2_285/0.35),transparent_60%)]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 opacity-[0.14] [background-image:linear-gradient(to_right,oklch(1_0_0/0.5)_1px,transparent_1px),linear-gradient(to_bottom,oklch(1_0_0/0.5)_1px,transparent_1px)] [background-size:48px_48px] [mask-image:radial-gradient(80%_70%_at_50%_32%,black,transparent)]"
          />

          <div className="relative z-10 flex items-center gap-2.5">
            <img
              src="/brand/fixflow-logo.png"
              alt=""
              width={40}
              height={40}
              className="size-10 rounded-xl object-cover shadow-[0_16px_36px_-18px_oklch(0.55_0.2_260/0.9)] ring-1 ring-white/15"
            />
            <span className="flex flex-col leading-tight">
              <span className="text-sm font-semibold tracking-tight text-white">
                {t('app.name')}
              </span>
              <span className="text-[11px] text-white/55">{t('auth.brandTagline')}</span>
            </span>
          </div>

          <div className="relative z-10 max-w-md">
            <p className="text-xs font-medium text-white/50">{t('auth.panel.eyebrow')}</p>
            <p className="mt-4 text-2xl leading-snug font-semibold text-balance text-white xl:text-[1.7rem]">
              {t('auth.panel.title')}
            </p>
            <p className="mt-3 text-sm leading-relaxed text-white/65">{t('auth.panel.body')}</p>

            <ul className="mt-8 flex flex-col gap-3.5">
              {points.map((point) => (
                <li key={point.text} className="flex items-start gap-2.5 text-sm text-white/80">
                  <point.icon
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-[oklch(0.78_0.13_255)]"
                  />
                  {point.text}
                </li>
              ))}
            </ul>
          </div>

          <div className="relative z-10 flex items-center gap-2 text-xs text-white/50">
            <ShieldCheck aria-hidden="true" className="size-3.5" />
            {t('auth.secureNote')}
          </div>
        </aside>
      </div>
    </div>
  );
}

/**
 * A form-level message.
 *
 * `role` is part of the API rather than the styling: a failed sign-in is an
 * `alert` a screen reader must hear immediately, while "we sent the link" is a
 * `status` that can wait for a pause. The text is always a translated string,
 * never the server's prose.
 */
export function AuthAlert({
  tone = 'error',
  role = 'alert',
  children,
}: {
  tone?: 'error' | 'info' | 'success';
  role?: 'alert' | 'status';
  children: ReactNode;
}) {
  const Icon = tone === 'error' ? AlertCircle : tone === 'success' ? CircleCheck : Info;

  return (
    <div
      role={role}
      className={cn(
        'flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm leading-relaxed',
        tone === 'error' &&
          'border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 text-[var(--color-danger)]',
        tone === 'success' &&
          'border-[var(--color-success)]/40 bg-[var(--color-success)]/10 text-[var(--color-ink)]',
        tone === 'info' &&
          'border-[var(--color-border)] bg-[var(--color-surface-raised)]/60 text-[var(--color-ink-muted)]',
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          'mt-0.5 size-4 shrink-0',
          tone === 'success' && 'text-[var(--color-success)]',
          tone === 'info' && 'text-[var(--color-info)]',
        )}
      />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A form-level failure, kept as its own name because every screen uses it. */
export function FormError({ messageKey }: { messageKey: string | null }) {
  const { t } = useTranslation();
  if (messageKey === null) return null;

  return <AuthAlert tone="error">{t(messageKey)}</AuthAlert>;
}

/** An informational or success message that does not interrupt. */
export function AuthNotice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'success';
  children: ReactNode;
}) {
  return (
    <AuthAlert tone={tone} role="status">
      {children}
    </AuthAlert>
  );
}

/**
 * The way back to the public page.
 *
 * A quiet link with a directional arrow rather than a button: leaving an auth
 * screen is navigation, and the arrow turns with the reading direction so "back"
 * points the way the eye goes.
 */
export function BackToSite() {
  const { t } = useTranslation();

  return (
    <Link
      to="/"
      className="group inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--color-ink-muted)] transition-colors hover:text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
    >
      <ArrowLeft
        aria-hidden="true"
        className="size-3.5 transition-transform duration-150 group-hover:-translate-x-0.5 rtl:-scale-x-100 rtl:group-hover:translate-x-0.5"
      />
      {t('actions.back')}
    </Link>
  );
}
