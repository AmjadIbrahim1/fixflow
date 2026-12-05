import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { useState } from 'react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { describe, expect, it } from 'vitest';

import { Dialog } from './dialog';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { resources } from '@/i18n';

/**
 * The keyboard contract of the dialog (P12-T3).
 *
 * `smoke.test.tsx` already proves the dialog is named, closes on Escape, and
 * returns focus to the button that opened it. What it does not prove is the part
 * a keyboard user meets *while* the dialog is open: that focus moves inside it,
 * that Tab cannot escape into the page behind, and that the background is hidden
 * from a screen reader. A hand-rolled `<div role="dialog">` fails all three
 * without failing anything else, so these are the assertions that keep the Radix
 * behaviour from being replaced by something prettier and worse.
 */
const i18n = i18next.createInstance();
await i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources,
  interpolation: { escapeValue: false },
});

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
        onOpenChange={setOpen}
        title="Edit work order"
        footer={
          <Button type="submit" form="dialog-form">
            Save
          </Button>
        }
      >
        <form id="dialog-form">
          <Input aria-label="Summary" />
        </form>
      </Dialog>
    </I18nextProvider>
  );
}

async function openDialog() {
  const user = userEvent.setup();
  render(<Harness />);

  // Captured before opening: the background becomes `aria-hidden` while the
  // dialog is open, so a role query would (correctly) stop finding it.
  const trigger = screen.getByRole('button', { name: 'Open dialog' });
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog');

  return { user, dialog, trigger };
}

describe('dialog keyboard focus', () => {
  it('moves focus into the dialog as soon as it opens', async () => {
    const { dialog } = await openDialog();

    // Radix focuses the first tabbable element, which is the close button here.
    // What matters is that the focus is not left on the trigger with the dialog
    // painted over it: every following Tab would travel through the page behind.
    await waitFor(() => {
      expect(dialog.contains(document.activeElement)).toBe(true);
    });
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('keeps Tab inside the dialog instead of walking into the page behind', async () => {
    const { user, dialog } = await openDialog();

    // Three focusables live in the dialog — close, summary, save. Six presses
    // therefore wrap twice, which is the case a one-directional check misses.
    for (let index = 0; index < 6; index += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it('wraps Shift+Tab from the first control back to the last', async () => {
    const { user } = await openDialog();
    const close = screen.getByRole('button', { name: 'Close' });

    await waitFor(() => {
      expect(close).toHaveFocus();
    });

    await user.tab({ shift: true });

    // A focus trap that only handles forward Tab leaves the keyboard user stuck
    // outside on the first backward press.
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
  });

  it('hides the rest of the page from assistive technology while it is open', async () => {
    const outside = document.createElement('button');
    outside.textContent = 'Outside the dialog';
    document.body.append(outside);

    try {
      await openDialog();

      // `aria-hidden` on the background is what stops a screen reader from
      // reading controls the modal has made unreachable with the pointer.
      await waitFor(() => {
        const hidden =
          outside.hasAttribute('aria-hidden') || outside.closest('[aria-hidden="true"]') !== null;
        expect(hidden).toBe(true);
      });
    } finally {
      outside.remove();
    }
  });

  it('closes from the close button and returns focus to the opener', async () => {
    const { user, trigger } = await openDialog();

    await user.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });
});
