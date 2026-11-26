import { cva, type VariantProps } from 'class-variance-authority';

import type { HTMLAttributes } from 'react';

import { cn } from '@/lib/cn';

/**
 * Badge variants.
 *
 * Every status and priority token has a matching `soft` background, so a badge
 * can be tinted without losing contrast in either theme.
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

export { badgeVariants };
