import { render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import LandingPage from './landing-page';

import { resources } from '@/i18n';

/**
 * The landing page (P2-T7).
 *
 * The plan names three guarantees: it renders in Arabic and English, both calls
 * to action lead somewhere real, and there is no horizontal scroll at 375 / 768 /
 * 1440. The last one is the reason this file exists — a stray `w-screen`, a
 * negative margin, or an oversized heading produces a page that scrolls sideways
 * on a phone, and nothing else in the suite looks at width at all.
 *
 * jsdom has no layout engine, so overflow cannot be *measured*. What is asserted
 * is the property that causes it: no element declares a fixed width wider than
 * the narrowest viewport, and no `w-screen` / `overflow-x` escape hatch is used to
 * paper over one. That is checkable, and it is the actual decision in the markup.
 */
const VIEWPORTS = [375, 768, 1440] as const;

const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function renderLanding() {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/']}>
        <LandingPage />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  document.documentElement.dir = 'ltr';
});

describe('landing page content', () => {
  it('renders in English', async () => {
    await i18n.changeLanguage('en');
    renderLanding();

    expect(
      screen.getByRole('heading', { level: 1, name: resources.en.translation.landing.title }),
    ).toBeInTheDocument();
    // The workflow is an ordered list because it is a sequence; a screen reader
    // should say "list of four", not read four unrelated headings. The section
    // carries the accessible name, so the heading is what is queried.
    expect(
      screen.getByRole('heading', { name: resources.en.translation.landing.flowTitle }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });

  it('renders in Arabic with the Arabic headline', async () => {
    await i18n.changeLanguage('ar');
    renderLanding();

    expect(
      screen.getByRole('heading', { level: 1, name: resources.ar.translation.landing.title }),
    ).toBeInTheDocument();

    // No English leaked through: a missing Arabic key would fall back to English
    // and look translated at a glance, so the heading is compared to the exact
    // Arabic string rather than to "something non-empty".
    expect(
      screen.queryByRole('heading', { name: resources.en.translation.landing.title }),
    ).not.toBeInTheDocument();

    await i18n.changeLanguage('en');
  });

  it('shows the four workflow stages in order in both languages', async () => {
    for (const language of ['en', 'ar'] as const) {
      await i18n.changeLanguage(language);
      const { unmount } = renderLanding();

      const items = screen.getAllByRole('listitem');
      const labels = items.map((item) => item.textContent ?? '');

      // Order is the message: report → triage → work → close. Rendering them in a
      // grid that visually reorders them would break the sentence.
      expect(labels[0]).toContain(resources[language].translation.landing.flow1);
      expect(labels[3]).toContain(resources[language].translation.landing.flow4);

      unmount();
    }

    await i18n.changeLanguage('en');
  });
});

describe('landing calls to action', () => {
  it('sends both calls to action to a public screen for an anonymous visitor', async () => {
    await i18n.changeLanguage('en');
    renderLanding();

    const primary = screen.getByRole('link', {
      name: new RegExp(resources.en.translation.landing.ctaPrimary, 'i'),
    });
    // "Sign in" legitimately appears twice — header and hero — so the hero's is
    // the one outside the banner.
    const secondary = screen
      .getAllByRole('link', {
        name: new RegExp(resources.en.translation.landing.ctaSecondary, 'i'),
      })
      .find((link) => link.closest('header') === null);
    expect(secondary).toBeDefined();

    // Real hrefs, not buttons with an onClick: these are navigations, and a link
    // is what makes them openable in a new tab and visible in the status bar.
    // A public page must not send a crawler into a guarded route (SEO audit,
    // 2026-12-06): the hero's primary call to action is `/login` until a session
    // exists, and the sign-in page forwards a signed-in visitor on to the app.
    expect(primary).toHaveAttribute('href', '/login');
    expect(secondary).toHaveAttribute('href', '/login');
  });

  it('points the header sign-in at the same place as the hero', async () => {
    await i18n.changeLanguage('en');
    renderLanding();

    const links = screen.getAllByRole('link', {
      name: new RegExp(resources.en.translation.landing.ctaSecondary, 'i'),
    });

    expect(links.length).toBe(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/login');
  });

  it('flips the arrow with the reading direction', async () => {
    await i18n.changeLanguage('ar');
    const { unmount } = renderLanding();

    // The arrow points where the eye moves. A fixed ArrowRight on an Arabic page
    // points backwards out of the button.
    const primary = screen.getByRole('link', {
      name: new RegExp(resources.ar.translation.landing.ctaPrimary),
    });
    expect(primary.querySelector('.lucide-arrow-left')).not.toBeNull();
    expect(primary.querySelector('.lucide-arrow-right')).toBeNull();

    unmount();
    await i18n.changeLanguage('en');
  });
});

describe('layout at the narrowest viewport', () => {
  it.each(VIEWPORTS)('declares no fixed width wider than %ipx', (width) => {
    renderLanding();

    for (const element of Array.from(document.querySelectorAll('*'))) {
      const inline = (element as HTMLElement).style.width;

      // Arbitrary Tailwind widths are the usual culprit (`w-[600px]`). The page
      // uses max-w-* with a full-width base instead, which shrinks.
      const arbitrary = element.className
        .toString()
        .match(/\bw-\[(\d+)px\]/g)
        ?.map((token) => Number(token.replace(/\D/g, '')));

      if (inline.endsWith('px')) expect(parseFloat(inline)).toBeLessThanOrEqual(width);
      for (const value of arbitrary ?? []) expect(value).toBeLessThanOrEqual(width);
    }
  });

  it('does not hide overflow to fake a fit', () => {
    renderLanding();

    for (const element of Array.from(document.querySelectorAll('*'))) {
      const classes = element.className.toString();

      // `overflow-x-hidden` on the page is how a sideways scroll gets "fixed"
      // while the content still cannot be reached at 375px.
      expect(classes).not.toMatch(/\boverflow-x-hidden\b/);
      expect(classes).not.toMatch(/\bw-screen\b/);
    }
  });

  it('keeps the hero heading on a responsive scale rather than one fixed size', () => {
    renderLanding();

    const heading = screen.getByRole('heading', { level: 1 });

    // `text-6xl` alone would be 60px at 375px wide. The `sm:`/`lg:` steps are what
    // let the same line fit a phone and still feel large on a desktop.
    expect(heading.className).toContain('text-4xl');
    expect(heading.className).toMatch(/\bsm:text-5xl\b/);
    expect(heading.className).toMatch(/\blg:text-6xl\b/);
  });
});
