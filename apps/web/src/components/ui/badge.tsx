import { cva, type VariantProps } from 'class-variance-authority';

import type { HTMLAttributes } from 'react';

import { cn } from '@/lib/cn';

/**
 * Badge variants.
 *
 * Each tone names the token pair it paints with. The four workflow tones
 * (`pending`, `assigned`, `progress`, `resolved`) exist so every request status
 * can have its own colour: `resolved` and `closed` are both "done" in intent but
 * must not look identical in a queue, and collapsing them onto one tone is how
 * that mistake gets made.
 *
 * Every tone has a matching `soft` background, so a badge stays legible in both
 * themes without a `dark:` variant.
 */
const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral:
          'border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-[var(--color-ink-muted)]',
        primary: 'border-transparent bg-[var(--color-primary-soft)] text-[var(--color-primary)]',
        success:
          'border-transparent bg-[var(--color-status-closed-soft)] text-[var(--color-success)]',
        warning:
          'border-transparent bg-[var(--color-status-waiting-soft)] text-[var(--color-warning)]',
        danger:
          'border-transparent bg-[var(--color-status-rejected-soft)] text-[var(--color-danger)]',
        info: 'border-transparent bg-[var(--color-status-assigned-soft)] text-[var(--color-info)]',
        pending:
          'border-transparent bg-[var(--color-status-pending-soft)] text-[var(--color-status-pending)]',
        assigned:
          'border-transparent bg-[var(--color-status-assigned-soft)] text-[var(--color-status-assigned)]',
        progress:
          'border-transparent bg-[var(--color-status-progress-soft)] text-[var(--color-status-progress)]',
        resolved:
          'border-transparent bg-[var(--color-status-resolved-soft)] text-[var(--color-status-resolved)]',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
