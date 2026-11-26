import { forwardRef, useId } from 'react';

import type { HTMLAttributes, InputHTMLAttributes, LabelHTMLAttributes, ReactNode } from 'react';

import { cn } from '@/lib/cn';

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1 p-5 pb-3', className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3 className={cn('text-base font-semibold text-[var(--color-ink)]', className)} {...props} />
  );
}

export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-sm text-[var(--color-ink-muted)]', className)} {...props} />;
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5 pt-0', className)} {...props} />;
}

export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex items-center gap-2 border-t border-[var(--color-border)] p-5', className)}
      {...props}
    />
  );
}

export const Label = forwardRef<HTMLLabelElement, LabelHTMLAttributes<HTMLLabelElement>>(
  ({ className, ...props }, ref) => (
    <label
      ref={ref}
      className={cn('text-sm font-medium text-[var(--color-ink)]', className)}
      {...props}
    />
  ),
);
Label.displayName = 'Label';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, invalid, ...props }, ref) => (
    <input
      ref={ref}
      // `aria-invalid` is what a screen reader announces and what the styling
      // keys off, so the visual and assistive states can never disagree.
      aria-invalid={invalid ? true : undefined}
      className={cn(
        'h-10 w-full rounded-md border bg-[var(--color-surface)] px-3 text-sm text-[var(--color-ink)]',
        'placeholder:text-[var(--color-ink-subtle)]',
        'focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-focus)]',
        'disabled:cursor-not-allowed disabled:opacity-60',
        invalid ? 'border-[var(--color-danger)]' : 'border-[var(--color-border-strong)]',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

export interface FieldProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label: ReactNode;
  /** Rendered under the control and referenced by `aria-describedby`. */
  hint?: ReactNode;
  /** Rendered under the control with `role="alert"` when present. */
  error?: ReactNode;
  required?: boolean;
  /**
   * Rendered with the wiring already computed.
   *
   * A render prop rather than a plain child: the ids depend on the error and
   * hint that only `Field` knows about, so the control must be created here to
   * receive them. Spreading `controlProps` is the whole contract.
   */
  children: (controlProps: {
    id: string;
    'aria-describedby': string | undefined;
    invalid: boolean;
  }) => ReactNode;
}

/**
 * A labelled form field.
 *
 * Owns the accessibility wiring every form needs: `htmlFor`, `aria-describedby`
 * across hint and error, and `role="alert"` on the message. Centralising it
 * means a new form cannot forget the association, and a screen reader gets the
 * same experience everywhere.
 */
export function Field({ label, hint, error, required, className, children, ...props }: FieldProps) {
  const generatedId = useId();
  const id = `field-${generatedId}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex flex-col gap-1.5', className)} {...props}>
      <Label htmlFor={id}>
        {label}
        {required ? (
          <span className="ms-1 text-[var(--color-danger)]" aria-hidden="true">
            *
          </span>
        ) : null}
      </Label>

      {children({ id, 'aria-describedby': describedBy, invalid: Boolean(error) })}

      {hint ? (
        <p id={hintId} className="text-xs text-[var(--color-ink-subtle)]">
          {hint}
        </p>
      ) : null}

      {error ? (
        <p id={errorId} role="alert" className="text-xs text-[var(--color-danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Small placeholder block used while a region loads. */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('animate-pulse rounded-md bg-[var(--color-surface-raised)]', className)}
      aria-hidden="true"
      {...props}
    />
  );
}
