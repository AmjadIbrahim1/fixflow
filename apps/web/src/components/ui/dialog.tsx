import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ReactNode } from 'react';

/**
 * A modal dialog, wrapping Radix.
 *
 * Radix is kept rather than reimplemented because the hard parts of a dialog are
 * the ones people forget: focus is trapped and restored, `Escape` closes, the
 * background is inert to screen readers, and `aria-labelledby` points at a real
 * heading. A hand-rolled `<div role="dialog">` gets none of that by default.
 *
 * `DialogDescription` is optional but the title is not: a dialog with no
 * accessible name is announced as "dialog" and nothing else.
 */
export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function Dialog({ open, onOpenChange, title, description, children, footer }: DialogProps) {
  const { t } = useTranslation();

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
        <DialogPrimitive.Content className="fixed inset-inline-1/2 top-1/2 z-50 flex w-[min(32rem,calc(100vw-2rem))] translate-x-[-50%] translate-y-[-50%] flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-xl rtl:translate-x-[50%]">
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <DialogPrimitive.Title className="text-base font-semibold text-[var(--color-ink)]">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-sm text-[var(--color-ink-muted)]">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogPrimitive.Close
              aria-label={t('actions.close')}
              className="rounded-md p-1 text-[var(--color-ink-muted)] hover:bg-[var(--color-primary-soft)] focus-visible:outline-2 focus-visible:outline-[var(--color-focus)]"
            >
              <X className="size-4" aria-hidden="true" />
            </DialogPrimitive.Close>
          </div>

          {children}

          {footer ? <div className="flex justify-end gap-2">{footer}</div> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
