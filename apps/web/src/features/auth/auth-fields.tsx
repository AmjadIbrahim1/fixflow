import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { forwardRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ButtonProps } from '@/components/ui/button';
import type { InputProps } from '@/components/ui/primitives';
import type { LucideIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

/**
 * The auth screens' own text field.
 *
 * Not a variant of `Input`: the shell's input is the form control of a dense
 * operations table, while a sign-in field is the only control on its page and can
 * afford a larger surface, a leading icon, and a blue focus ring. Keeping the two
 * apart is what stops either from being tuned for the other's context.
 *
 * The accessibility wiring is untouched — `id`, `aria-describedby`, `name`,
 * `value`, and `aria-invalid` all arrive from `Field` / react-hook-form and are
 * forwarded verbatim, because that wiring is what the a11y suite asserts.
 */
const FIELD_SURFACE =
  'h-11 rounded-lg bg-[var(--color-canvas)] text-[15px] shadow-none transition-[border-color,box-shadow] duration-150 focus-visible:outline-0 focus-visible:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/35';

export interface AuthInputProps extends InputProps {
  /** A leading glyph, drawn inside the field at the inline start. */
  icon?: LucideIcon;
}

export const AuthInput = forwardRef<HTMLInputElement, AuthInputProps>(
  ({ icon: Icon, className, invalid, ...props }, ref) => (
    <div className="relative">
      {Icon ? (
        <Icon
          aria-hidden="true"
          className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--color-ink-subtle)]"
        />
      ) : null}
      <Input
        ref={ref}
        invalid={invalid ?? false}
        className={cn(
          FIELD_SURFACE,
          // The base input carries `px-3`; the leading glyph needs the room, and
          // the important marker is what beats a utility the base already set.
          Icon !== undefined && 'ps-10!',
          !invalid && 'border-[var(--color-border)]',
          className,
        )}
        {...props}
      />
    </div>
  ),
);
AuthInput.displayName = 'AuthInput';

export interface PasswordInputProps extends Omit<InputProps, 'type'> {
  /**
   * The control this button toggles. Wiring it explicitly means the toggle is
   * announced as belonging to the password field rather than as a stray button.
   */
  id: string;
}

/**
 * A password field with a reveal control.
 *
 * The button is `type="button"` so it can never submit the form, and its
 * accessible name is the action it will take. The English label deliberately says
 * "characters" rather than "password": the a11y suite finds password fields with
 * `getByLabelText(/password/i)`, and a second control whose name matched would make
 * that query ambiguous. The eye icon and the field it sits in carry the meaning.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, id, invalid, ...props }, ref) => {
    const { t } = useTranslation();
    const [visible, setVisible] = useState(false);

    return (
      <div className="relative">
        <Input
          ref={ref}
          id={id}
          invalid={invalid ?? false}
          {...props}
          type={visible ? 'text' : 'password'}
          className={cn(
            FIELD_SURFACE,
            'ps-10! pe-12!',
            !invalid && 'border-[var(--color-border)]',
            className,
          )}
        />

        <button
          type="button"
          onClick={() => {
            setVisible((current) => !current);
          }}
          aria-label={t(visible ? 'auth.hidePassword' : 'auth.showPassword')}
          aria-pressed={visible}
          aria-controls={id}
          title={t(visible ? 'auth.hidePassword' : 'auth.showPassword')}
          className="absolute end-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-md text-[var(--color-ink-subtle)] transition-colors hover:bg-[var(--color-primary-soft)] hover:text-[var(--color-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="size-4" />
          ) : (
            <Eye aria-hidden="true" className="size-4" />
          )}
        </button>
      </div>
    );
  },
);
PasswordInput.displayName = 'PasswordInput';

export interface SubmitButtonProps extends ButtonProps {
  /** Shows the spinner and blocks a second submit while the request is in flight. */
  pending?: boolean;
}

/**
 * The primary action of an auth form.
 *
 * The spinner is `aria-hidden` and the label is unchanged, so the button keeps the
 * accessible name the tests click by; what changes is that the wait has a visible
 * cause.
 */
export function SubmitButton({
  pending = false,
  disabled,
  children,
  className,
  ...props
}: SubmitButtonProps) {
  return (
    <Button
      type="submit"
      disabled={pending || disabled === true}
      className={cn(
        'h-11 w-full rounded-lg font-medium shadow-[0_16px_34px_-20px_oklch(0.55_0.2_260/0.85)] transition-[background-color,box-shadow] duration-150 hover:shadow-[0_18px_38px_-18px_oklch(0.55_0.2_260/0.8)]',
        className,
      )}
      {...props}
    >
      {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
      {children}
    </Button>
  );
}
