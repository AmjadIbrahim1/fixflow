import {
  ArrowLeft,
  ArrowRight,
  ClipboardList,
  MessageSquare,
  ShieldCheck,
  Timer,
  UserCheck,
  Wrench,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { LucideIcon } from 'lucide-react';

import { PublicHeader } from '@/components/layout/public-header';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useSessionState } from '@/session/session-context';
import { useLanguageStore } from '@/stores/language-store';

/**
 * Landing page.
 *
 * Design direction, chosen for this brief rather than a template:
 *
 * The subject is *maintenance operations*, so the page borrows the visual logic
 * of a work order — a numbered, ruled document — instead of the usual
 * hero-plus-three-cards. The hero is a single oversized line of type with the
 * workflow rendered underneath as a schematic strip: four stages joined by a
 * rule, each with a monospace step index. Rules and hairlines do the structuring
 * work, because a queue is a table, not a mood.
 *
 * Type carries the personality: one family (Inter / IBM Plex Sans Arabic), used
 * at a large display size, and monospace *only* for the stage indices — places
 * where the content really is machine-like.
 *
 * **The page is full-bleed.** The header, the hero and the footer are wide bands;
 * each band's content sits in one `max-w-7xl` column with the same gutters, so the
 * rules line up from the top of the page to the bottom at every width. The hero
 * itself is built on the product artwork: the image is the backdrop, a dark scrim
 * puts the Arabic headline on top of it, and a blue bloom keeps the accent present
 * without washing the photograph out.
 */
export default function LandingPage() {
  const { t } = useTranslation();
  const language = useLanguageStore((state) => state.language);
  const session = useSessionState();

  // The chevron follows the reading direction: it points the way the eye moves.
  const Forward = language === 'ar' ? ArrowLeft : ArrowRight;
  const isArabic = language === 'ar';

  /**
   * Tracking is a Latin typographic device. In Arabic it opens the joins between
   * letters, which reads as damage rather than emphasis, so the display and
   * label treatments drop it in that direction instead of exporting one
   * convention to both scripts.
   */
  const displayTracking = isArabic ? undefined : 'tracking-tight';
  const label = cn(
    'text-xs font-medium text-[var(--color-ink-muted)]',
    !isArabic && 'uppercase tracking-[0.12em]',
  );
  /** The arrow continues the gesture on hover, inward in the reading direction. */
  const arrowMotion = isArabic
    ? 'transition-transform duration-200 group-hover:-translate-x-0.5'
    : 'transition-transform duration-200 group-hover:translate-x-0.5';

  /** One gutter set for every band, so the page has a single left/right edge. */
  const gutter = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-10';

  const stages: { index: string; title: string; body: string; icon: LucideIcon }[] = [
    { index: '01', title: t('landing.flow1'), body: t('landing.flow1Body'), icon: ClipboardList },
    { index: '02', title: t('landing.flow2'), body: t('landing.flow2Body'), icon: ShieldCheck },
    { index: '03', title: t('landing.flow3'), body: t('landing.flow3Body'), icon: Wrench },
    { index: '04', title: t('landing.flow4'), body: t('landing.flow4Body'), icon: Timer },
  ];

  const values: { title: string; body: string; icon: LucideIcon }[] = [
    {
      title: t('landing.value1Title'),
      body: t('landing.value1Body'),
      icon: MessageSquare,
    },
    {
      title: t('landing.value2Title'),
      body: t('landing.value2Body'),
      icon: UserCheck,
    },
    {
      title: t('landing.value3Title'),
      body: t('landing.value3Body'),
      icon: Timer,
    },
  ];

  return (
    <div className="min-h-dvh w-full bg-[var(--color-canvas)]">
      {/* One bar, one rule: the wordmark, the two switches, and the way in. It
          stays at the top while the document scrolls under it, so the language
          control never leaves reach. Shared with the authentication screens, so
          a visitor cannot land on a screen whose header has fewer ways out. */}
      <PublicHeader container="wide" />

      <main className="w-full">
        {/* Hero: the product artwork as a full-bleed backdrop, darkened so the
            headline, the copy, and both calls to action keep AA contrast. Three
            layers do the work: the image, a near-opaque ink scrim, and one
            low-intensity blue bloom. */}
        <section className="relative isolate w-full overflow-hidden border-b border-white/10">
          <picture>
            <source srcSet="/media/showcase.webp" type="image/webp" />
            <img
              src="/media/showcase.png"
              alt=""
              aria-hidden="true"
              width={1200}
              height={800}
              loading="eager"
              fetchPriority="high"
              className="pointer-events-none absolute inset-0 size-full object-cover object-center"
            />
          </picture>

          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[#09090b]/85"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgb(9_9_11/0.55),transparent_38%,rgb(9_9_11/0.7))]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_60%_at_82%_8%,oklch(0.62_0.19_262/0.35),transparent_72%)]"
          />

          <div
            className={cn(
              gutter,
              'relative flex min-h-[30rem] flex-col justify-center pt-16 pb-20 sm:min-h-[34rem] sm:pt-24 lg:min-h-[38rem] lg:pt-28 lg:pb-24',
            )}
          >
            <h1
              className={cn(
                'max-w-3xl text-4xl leading-[1.15] font-semibold text-balance text-white sm:text-5xl lg:text-6xl',
                displayTracking,
              )}
            >
              {t('landing.title')}
            </h1>

            <p className="mt-5 max-w-xl text-base leading-relaxed text-white/75 sm:text-lg">
              {t('landing.subtitle')}
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-3">
              <Button
                size="lg"
                asChild
                className="group h-11 gap-2 px-6 shadow-[0_18px_40px_-22px_oklch(0.55_0.2_260/0.9)] transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_22px_46px_-20px_oklch(0.55_0.2_260/0.85)]"
              >
                {/* A public page should not send a crawler into a redirect chain:
                    an anonymous visitor goes to sign-in, a signed-in one straight to
                    the dashboard (2026-12-06, SEO audit finding). */}
                <a href={session.status === 'authenticated' ? '/app/dashboard' : '/login'}>
                  {t('landing.ctaPrimary')}
                  <Forward aria-hidden="true" className={arrowMotion} />
                </a>
              </Button>
              {session.status === 'loading' ? (
                // Same footprint as the button it will become, and never a
                // clickable "sign in" shown to somebody who is already signed in.
                <span
                  aria-hidden="true"
                  className="inline-flex h-11 w-32 items-center justify-center rounded-md border border-white/25 bg-white/10"
                />
              ) : (
                <Button
                  size="lg"
                  variant="secondary"
                  asChild
                  className="h-11 px-6 transition-colors hover:border-[var(--color-primary)]/45"
                >
                  {/* Someone already signed in is not offered a sign-in form: the
                      second call to action becomes the way into their workspace. */}
                  {session.status === 'authenticated' ? (
                    <a href="/app">{t('nav.dashboard')}</a>
                  ) : (
                    <a href="/login">{t('landing.ctaSecondary')}</a>
                  )}
                </Button>
              )}
            </div>
          </div>
        </section>

        {/* Workflow strip: a real sequence, so numbered markers are earned. The
            stage number is the rhythm; the hover state lifts the card rather
            than tinting the whole row. */}
        <section
          aria-labelledby="flow-heading"
          className="w-full border-b border-[var(--color-border)]"
        >
          <div className={cn(gutter, 'py-14 sm:py-16')}>
            <h2 id="flow-heading" className={label}>
              {t('landing.flowTitle')}
            </h2>

            <ol className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {stages.map((stage) => (
                <li
                  key={stage.index}
                  className="group relative flex flex-col gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 transition-[border-color,background-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-[var(--color-primary)]/45 hover:bg-[var(--color-surface-raised)] hover:shadow-[0_20px_44px_-30px_rgb(0_0_0/0.65)]"
                >
                  {/* A rule between the index and the icon: the card reads as one
                      ruled row of a work order, and the four rules line up across
                      the strip at every step. */}
                  <div className="flex items-center gap-2.5">
                    <span className="numeric inline-flex h-6 min-w-7 items-center justify-center rounded-md bg-[var(--color-primary-soft)] px-1.5 text-[11px] font-semibold text-[var(--color-primary)]">
                      {stage.index}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-px flex-1 bg-[var(--color-border)] transition-colors duration-200 group-hover:bg-[var(--color-primary)]/30"
                    />
                    <stage.icon
                      className="size-4 shrink-0 text-[var(--color-ink-subtle)] transition-colors duration-200 group-hover:text-[var(--color-primary)]"
                      aria-hidden="true"
                    />
                  </div>
                  <h3 className="text-sm font-semibold text-[var(--color-ink)]">{stage.title}</h3>
                  <p className="text-sm leading-relaxed text-[var(--color-ink-muted)]">
                    {stage.body}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Values: three sentences, each on its own quiet surface. The icon is
            the accent; the words carry the meaning. Still a description list —
            these are term/definition pairs, not cards competing with the strip
            above. */}
        <section
          aria-labelledby="values-heading"
          className="w-full border-b border-[var(--color-border)]"
        >
          <div className={cn(gutter, 'py-14 sm:py-16')}>
            <h2 id="values-heading" className={label}>
              {t('landing.valuesTitle')}
            </h2>

            <dl className="mt-6 flex flex-col gap-3">
              {values.map((value) => (
                <div
                  key={value.title}
                  className="group grid gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 transition-colors duration-200 hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-raised)] sm:grid-cols-[minmax(0,18rem)_1fr] sm:items-start sm:gap-8 sm:p-6"
                >
                  <dt className="flex items-center gap-2.5 text-base font-medium text-[var(--color-ink)]">
                    <span
                      aria-hidden="true"
                      className="grid size-8 shrink-0 place-items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-primary-soft)] text-[var(--color-primary)] transition-colors duration-200 group-hover:border-[var(--color-primary)]/40"
                    >
                      <value.icon className="size-4" />
                    </span>
                    {value.title}
                  </dt>
                  <dd className="max-w-2xl text-sm leading-relaxed text-[var(--color-ink-muted)] sm:pt-1">
                    {value.body}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      </main>

      <footer className="w-full">
        <div className={cn(gutter, 'py-8')}>
          <p className="text-xs text-[var(--color-ink-muted)]">{t('landing.footer')}</p>
        </div>
      </footer>
    </div>
  );
}
