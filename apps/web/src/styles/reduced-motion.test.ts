import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * `prefers-reduced-motion` (P12-T3).
 *
 * jsdom has no media-query engine and never applies a stylesheet, so the only
 * honest way to test this is against the stylesheet itself. The rule is load
 * bearing: the app animates the sidebar, the theme toggle, and a spinning
 * loading indicator, and for a user with a vestibular disorder those are not
 * decoration. If the block is deleted or the `!important` is dropped (Tailwind
 * utilities carry their own duration), nothing else in the suite notices.
 *
 * Reading source in a test is unusual; the alternative is claiming a preference
 * is honoured because a string appeared in a file nobody asserted.
 */
/**
 * Read from disk rather than through Vite: in the jsdom environment
 * `import.meta.url` is an `http://` URL, and `fs` only accepts a file path. Both
 * `pnpm -C apps/web test` and `pnpm -r test` run this package with its own
 * directory as the working directory, which is what makes the relative path
 * stable.
 */
const stylesheetPath = resolve(process.cwd(), 'src/styles/globals.css');
const mainPath = resolve(process.cwd(), 'src/main.tsx');
const css = readFileSync(stylesheetPath, 'utf8');
const main = readFileSync(mainPath, 'utf8');

function reducedMotionBlock(): string {
  const match = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n {2}\}/);
  if (match === null || match[1] === undefined) {
    throw new Error('globals.css has no prefers-reduced-motion block');
  }
  return match[1];
}

describe('reduced motion', () => {
  it('ships the stylesheet that carries the rule', () => {
    // A rule in a file nobody imports is not a feature.
    expect(main).toContain('@/styles/globals.css');
  });

  it('covers elements, pseudo-elements, and both animation and transition', () => {
    const block = reducedMotionBlock();

    expect(block).toContain('*');
    expect(block).toContain('*::before');
    expect(block).toContain('*::after');

    // `!important` is required: Tailwind's `duration-200` and `animate-spin`
    // utilities are single-class rules that would otherwise win.
    expect(block).toMatch(/animation-duration:\s*0\.01ms\s*!important/);
    expect(block).toMatch(/transition-duration:\s*0\.01ms\s*!important/);
  });

  it('stops an animation from repeating and smooth scrolling from continuing', () => {
    const block = reducedMotionBlock();

    // A near-zero duration that repeats forever is still infinite motion.
    expect(block).toMatch(/animation-iteration-count:\s*1\s*!important/);
    expect(block).toMatch(/scroll-behavior:\s*auto\s*!important/);
  });
});
