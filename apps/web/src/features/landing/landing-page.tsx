import { ArrowLeft, ArrowRight, ClipboardList, ShieldCheck, Timer, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { Button } from '@/components/ui/button';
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
 * at a large display size with tight tracking, and monospace *only* for the
 * stage indices and the status chips — places where the content really is
 * machine-like. No gradient washes, no card grid, no eyebrow labels above every
 * section.
 *
 * Deliberately restrained: one accent colour, one memorable element (the
 * workflow strip), everything else quiet.
 */
export default function LandingPage() {
  const { t } = useTranslation();
  const language = useLanguageStore((state) => state.language);

  // The chevron follows the reading direction: it points the way the eye moves.
  const Forward = language === 'ar' ? ArrowLeft : ArrowRight;

  const stages = [
    { index: '01', title: t('landing.flow1'), body: t('landing.flow1Body'), icon: ClipboardList },
    { index: '02', title: t('landing.flow2'), body: t('landing.flow2Body'), icon: ShieldCheck },
    { index: '03', title: t('landing.flow3'), body: t('landing.flow3Body'), icon: Wrench },
    { index: '04', title: t('landing.flow4'), body: t('landing.flow4Body'), icon: Timer },
  ];

  const values = [
    { title: t('landing.value1Title'), body: t('landing.value1Body') },
    { title: t('landing.value2Title'), body: t('landing.value2Body') },
    { title: t('landing.value3Title'), body: t('landing.value3Body') },
  ];

  return (
    <div className="min-h-dvh bg-[var(--color-canvas)]">
      <header className="mx-auto flex w-full max-w-6xl items-center gap-3 px-5 py-5 sm:px-8">
        <span
          aria-hidden="true"
          className="grid size-8 place-items-center rounded-md bg-[var(--color-primary)] text-xs font-bold text-[var(--color-primary-ink)]"
        >
          FF
        </span>
        <span className="text-sm font-semibold tracking-tight">{t('app.name')}</span>

        <div className="ms-auto flex items-center gap-1">
          <LanguageSwitcher />
          <ThemeToggle />
          <Button variant="ghost" size="sm" asChild className="ms-1">
            <a href="/login">{t('auth.signIn')}</a>
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-5 sm:px-8">
        {/* Hero: one statement, set large. The workflow strip below it is the
            memorable element; the headline stays plain so they do not compete. */}
        <section className="border-t border-[var(--color-border-strong)] pt-10 pb-12 sm:pt-16">
          <h1 className="max-w-3xl text-4xl leading-[1.15] font-semibold tracking-tight text-balance text-[var(--color-ink)] sm:text-5xl lg:text-6xl">
            {t('landing.title')}
          </h1>

          <p className="mt-5 max-w-xl text-base leading-relaxed text-[var(--color-ink-muted)] sm:text-lg">
            {t('landing.subtitle')}
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Button size="lg" asChild>
              <a href="/app/dashboard">
                {t('landing.ctaPrimary')}
                <Forward aria-hidden="true" />
              </a>
            </Button>
            <Button size="lg" variant="secondary" asChild>
              <a href="/login">{t('landing.ctaSecondary')}</a>
            </Button>
          </div>
        </section>

        {/* Workflow strip: a real sequence, so numbered markers are earned. */}
        <section
          aria-labelledby="flow-heading"
          className="border-t border-[var(--color-border)] py-12"
        >
          <h2
            id="flow-heading"
            className="text-xs font-medium tracking-[0.12em] text-[var(--color-ink-subtle)] uppercase"
          >
            {t('landing.flowTitle')}
          </h2>

          <ol className="mt-6 grid gap-px overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-border)] sm:grid-cols-2 lg:grid-cols-4">
            {stages.map((stage) => (
              <li key={stage.index} className="flex flex-col gap-3 bg-[var(--color-surface)] p-5">
                <div className="flex items-baseline gap-2">
                  <span className="numeric text-xs font-medium text-[var(--color-primary)]">
                    {stage.index}
                  </span>
                  <stage.icon
                    className="size-4 text-[var(--color-ink-subtle)]"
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
        </section>

        {/* Values: sentences in a ruled list, not three identical cards. A card
            grid here would say nothing the words do not. */}
        <section
          aria-labelledby="values-heading"
          className="border-t border-[var(--color-border)] py-12"
        >
          <h2
            id="values-heading"
            className="text-xs font-medium tracking-[0.12em] text-[var(--color-ink-subtle)] uppercase"
          >
            {t('landing.valuesTitle')}
          </h2>

          <dl className="mt-6 flex flex-col">
            {values.map((value) => (
              <div
                key={value.title}
                className="grid gap-1 border-b border-[var(--color-border)] py-5 sm:grid-cols-[minmax(0,18rem)_1fr] sm:gap-8"
              >
                <dt className="text-base font-medium text-[var(--color-ink)]">{value.title}</dt>
                <dd className="max-w-2xl text-sm leading-relaxed text-[var(--color-ink-muted)]">
                  {value.body}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </main>

      <footer className="mx-auto w-full max-w-6xl border-t border-[var(--color-border)] px-5 py-8 sm:px-8">
        <p className="text-xs text-[var(--color-ink-subtle)]">{t('landing.footer')}</p>
      </footer>
    </div>
  );
}
