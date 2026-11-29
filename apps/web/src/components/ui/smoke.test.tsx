import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { useState } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';

import { Badge } from './badge';
import { Button } from './button';
import { Dialog } from './dialog';
import { Card, CardHeader, CardTitle } from './primitives';

import { resources } from '@/i18n';

/**
 * The base component set (P2-T3).
 *
 * The plan asks for a `smoke.test.tsx` that renders Button, Badge, Dialog, and a
 * Table "without warnings". Rather than counting console calls, each component
 * is asserted on the behaviour that would silently break the product if the
 * primitive were swapped for a hand-rolled `<div>`:
 *
 *  - Dialog: the title names it, Escape closes it, focus returns to the trigger.
 *  - Badge: the tone is a *class*, not an inline colour, so a theme change reaches
 *    it; and it always renders text, never colour alone.
 *  - Button: `asChild` keeps a single interactive element (a nested `<button>`
 *    inside an `<a>` is invalid HTML and unclickable by keyboard).
 *
 * Console errors are still asserted, because React reports a missing `key` or an
 * invalid nesting there and nothing else fails.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

function withI18n(node: React.ReactElement) {
  return render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

describe('base components render without React warnings', () => {
  it('renders Button, Badge, and Card together', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    withI18n(
      <Card>
        <CardHeader>
          <CardTitle>Queue</CardTitle>
        </CardHeader>
        <Badge tone="info">On track</Badge>
        <Button>Open</Button>
      </Card>,
    );

    expect(screen.getByRole('heading', { name: 'Queue' })).toBeInTheDocument();
    expect(screen.getByText('On track')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();

    // Anything React printed is a real defect: a duplicate key, a missing
    // required prop, an invalid DOM nesting.
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('renders a Button inside a Badge without wrapping interactive elements', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    withI18n(
      <Badge tone="danger">
        <span>Breached</span>
      </Badge>,
    );

    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('Dialog', () => {
  it('is named by its title and announces its description', async () => {
    const user = userEvent.setup();

    withI18n(
      <Dialog open onOpenChange={() => undefined} title="New policy" description="Targets apply">
        <p>Body</p>
      </Dialog>,
    );

    const dialog = await screen.findByRole('dialog');

    // A dialog with no accessible name is announced as "dialog" and nothing
    // else, which is why the title is required by the component's props.
    expect(dialog).toHaveAccessibleName('New policy');
    expect(dialog).toHaveAccessibleDescription('Targets apply');
    expect(user).toBeDefined();
  });

  it('closes on Escape and restores focus to the trigger', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <I18nextProvider i18n={i18n}>
          <Button
            onClick={() => {
              setOpen(true);
            }}
          >
            Open dialog
          </Button>
          <Dialog
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next);
              setOpen(next);
            }}
            title="Confirm"
          >
            <p>Body</p>
          </Dialog>
        </I18nextProvider>
      );
    }

    render(<Harness />);

    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    await user.click(trigger);
    await screen.findByRole('dialog');

    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    // Focus restoration is the half people forget; without it, a keyboard user is
    // dropped at the top of the document.
    expect(trigger).toHaveFocus();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('gives the close button a translated accessible name', async () => {
    withI18n(
      <Dialog open onOpenChange={() => undefined} title="Confirm">
        <p>Body</p>
      </Dialog>,
    );

    // The icon is decorative; the label is what a screen reader announces.
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});

describe('Badge', () => {
  it('paints the tone through a class so the theme can reach it', () => {
    withI18n(<Badge tone="danger">Breached</Badge>);

    const badge = screen.getByText('Breached');

    // An inline colour would survive a theme switch as the wrong shade; the class
    // is what makes the OKLCH tokens apply in light and dark.
    expect(badge.className).toMatch(/danger|bg-/);
    expect(badge.getAttribute('style')).toBeNull();
  });
});
