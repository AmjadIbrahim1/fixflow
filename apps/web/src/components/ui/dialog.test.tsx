import { render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';

import { Dialog } from './dialog';

import { resources } from '@/i18n';

/**
 * Dialog positioning (2026-11-29 audit).
 *
 * The content used `inset-inline-1/2`, which is not a Tailwind v4 utility — only
 * `start-*`/`end-*` emit `inset-inline-start/end` — so the element had **no**
 * horizontal anchor and the surviving `translate-x-[-50%]` moved it off-centre from
 * its static position. Nothing in the suite could see it, because no test looked at
 * the positioning classes at all.
 *
 * This test cannot evaluate Tailwind, so it does the next best thing: it pins the
 * exact utility that is known to emit the rule, and refuses the one that does not.
 */
const instance = i18n.createInstance();
await instance.init({ lng: 'en', fallbackLng: 'en', resources, returnNull: false });

function renderDialog() {
  return render(
    <I18nextProvider i18n={instance}>
      <Dialog open onOpenChange={() => undefined} title="Confirm">
        <p>body</p>
      </Dialog>
    </I18nextProvider>,
  );
}

describe('Dialog positioning', () => {
  it('anchors itself with a utility Tailwind v4 actually emits', () => {
    renderDialog();

    const content = screen.getByRole('dialog');

    expect(content.className).toContain('start-1/2');
    expect(content.className).not.toContain('inset-inline-1');
  });

  it('centres with logical properties only', () => {
    renderDialog();

    const content = screen.getByRole('dialog');

    // Physical `left-*`/`right-*` would need a mirrored stylesheet for RTL; the
    // direction-aware translate is what keeps one layout.
    expect(content.className).not.toMatch(/\b(left|right)-1\/2\b/);
    expect(content.className).toContain('translate-x-[-50%]');
    expect(content.className).toContain('rtl:translate-x-[50%]');
  });
});
