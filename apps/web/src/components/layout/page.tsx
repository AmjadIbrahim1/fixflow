import type { ReactNode } from 'react';

export interface PageProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children?: ReactNode;
}

/**
 * Standard page frame.
 *
 * Every operations screen has the same header anatomy — title, one-line
 * purpose, actions on the inline end — so the eye lands in the same place on
 * every page. Centralising it also keeps the heading level correct for screen
 * readers (`h1` per page).
 */
export function Page({ title, description, actions, children }: PageProps) {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--color-ink)]">{title}</h1>
          {description ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </div>

      {children}
    </div>
  );
}
