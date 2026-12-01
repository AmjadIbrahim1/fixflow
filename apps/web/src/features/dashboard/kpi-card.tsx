import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { Link } from 'react-router';

import type { ReactNode } from 'react';

import { Card } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

/** How a KPI compares with the same number over the previous window. */
export type TrendDirection = 'up' | 'down' | 'flat';

export interface KpiCardProps {
  /** Stable id for the test that pins each card to its own number. */
  testId: string;
  label: string;
  value: number;
  /**
   * Why the number exists, in one short line.
   *
   * Present because two cards count things whose names look alike: "overdue" on this
   * screen counts a broken response *or* resolution promise, while the table below
   * lists resolution lateness only. The explanation belongs on the card.
   */
  hint?: string;
  /** Link to the screen that owns the number, so the card is a way in, not a wall. */
  href?: string;
  /** Rendered when the number is a count of something good (resolutions). */
  direction?: TrendDirection;
  /** Optional emphasis for a number that is itself a problem, e.g. overdue. */
  tone?: 'default' | 'danger';
  /** A tiny inline series; only drawn when there is real data to draw. */
  sparkline?: number[];
}

/**
 * A single number with its name.
 *
 * Deliberately not a chart library at this size: six KPI cards with six
 * `<ResponsiveContainer>`s would mount six resize observers before the page settles,
 * and the sparkline is the only visual a card needs. The trend chart below is the one
 * place a real chart pays for itself.
 *
 * Nothing here invents a number. A card with no data renders the zero the API sent;
 * a card never renders a dash in place of a value, because "0" and "unknown" are
 * different answers and only one of them is true.
 */
export function KpiCard({
  testId,
  label,
  value,
  hint,
  href,
  direction,
  tone = 'default',
  sparkline,
}: KpiCardProps) {
  const content = (
    <Card
      data-testid={testId}
      className={cn(
        'flex h-full flex-col gap-2 p-4 transition-colors',
        href !== undefined && 'hover:border-[var(--color-border-strong)]',
      )}
    >
      <p className="text-xs font-medium text-[var(--color-ink-muted)]">{label}</p>

      <p className="flex items-baseline gap-2">
        <span
          className={cn(
            'numeric text-2xl font-semibold tracking-tight',
            tone === 'danger' && value > 0
              ? 'text-[var(--color-danger)]'
              : 'text-[var(--color-ink)]',
          )}
        >
          {value}
        </span>
        {direction ? <DirectionGlyph direction={direction} /> : null}
      </p>

      {sparkline && sparkline.length > 1 ? <Sparkline points={sparkline} /> : null}

      {hint ? (
        <p className="text-[11px] leading-snug text-[var(--color-ink-subtle)]">{hint}</p>
      ) : null}
    </Card>
  );

  if (href === undefined) return content;

  return (
    <Link
      to={href}
      className="block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
    >
      {content}
    </Link>
  );
}

function DirectionGlyph({ direction }: { direction: TrendDirection }): ReactNode {
  const icon =
    direction === 'up' ? (
      <ArrowUpRight aria-hidden="true" className="size-4" />
    ) : direction === 'down' ? (
      <ArrowDownRight aria-hidden="true" className="size-4" />
    ) : (
      <Minus aria-hidden="true" className="size-4" />
    );

  // Icon only: the surrounding sentence (the card's accessible summary) carries the
  // meaning, and a second "up" here would be read twice.
  return (
    <span aria-hidden="true" className="text-[var(--color-ink-subtle)]">
      {icon}
    </span>
  );
}

/**
 * A 30-point inline series.
 *
 * `aria-hidden` and no axes: it is decoration around a number that is already stated
 * in text. The accessible version of the same data is the trend table, which the
 * page renders separately — duplicating it in seven places would make the screen
 * reader read the same month six times.
 *
 * Drawn with a `polyline` rather than Recharts: one path, no library mount.
 */
function Sparkline({ points }: { points: number[] }) {
  const width = 100;
  const height = 24;
  const max = Math.max(...points, 1);
  const step = points.length > 1 ? width / (points.length - 1) : 0;

  const coordinates = points
    .map((value, index) => {
      const x = Number((index * step).toFixed(2));
      const y = Number((height - (value / max) * height).toFixed(2));
      return `${x},${y}`;
    })
    .join(' ');

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      className="h-6 w-full"
      preserveAspectRatio="none"
      focusable="false"
    >
      <polyline
        points={coordinates}
        fill="none"
        stroke="var(--color-primary)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
