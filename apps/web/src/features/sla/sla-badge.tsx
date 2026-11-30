import { AlertTriangle, CircleDot, ShieldCheck, ShieldX } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { SlaBadge as SlaBadgeData, SlaState } from './sla-api';

import { Badge, type BadgeProps } from '@/components/ui/badge';

/**
 * The SLA badge (P7-T5).
 *
 * Four rules, each of which a plainer component would get wrong:
 *
 *  1. **Icon + label + colour, always together.** Colour alone fails for colour-blind
 *     users and disappears in grayscale print. That rule was settled in P2 for status
 *     badges and it matters more here, because "breached" is the one word a manager
 *     must not have to infer from a shade of red.
 *  2. **`null` renders nothing, not "on track".** A tenant with no policy has made no
 *     promise, and a green badge would invent one.
 *  3. **A running pause says so.** A clock stopped at "2h left" for three hours reads
 *     as a broken timer unless the badge says it is paused.
 *  4. **`met` and `completed` are not `on_track`.** They are finished; a finished
 *     request in a workload view must not look like one still racing a deadline.
 */

interface SlaPresentation {
  tone: NonNullable<BadgeProps['tone']>;
  Icon: typeof CircleDot;
}

const PRESENTATION: Record<SlaState, SlaPresentation> = {
  on_track: { tone: 'info', Icon: CircleDot },
  at_risk: { tone: 'warning', Icon: AlertTriangle },
  breached: { tone: 'danger', Icon: ShieldX },
  completed: { tone: 'resolved', Icon: ShieldCheck },
  met: { tone: 'success', Icon: ShieldCheck },
};

/**
 * Time left, in the coarsest honest unit.
 *
 * "3d" and "45m" are answers a person can act on; an exact "2 days 3 hours 14
 * minutes" is precision nobody asked for whose width changes every minute.
 */
export function formatRemaining(dueAt: string, now: Date): string {
  const ms = new Date(dueAt).getTime() - now.getTime();
  const overdue = ms < 0;
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  const magnitude =
    days >= 1 ? `${days}d` : hours >= 1 ? `${hours}h` : minutes >= 1 ? `${minutes}m` : 'under 1m';

  return overdue ? `-${magnitude}` : magnitude;
}

/** Pause length in the same coarse units, for the "paused 2h" note. */
function formatPaused(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 1) return `${hours}h`;
  if (minutes >= 1) return `${minutes}m`;
  return '<1m';
}

export interface SlaBadgeProps {
  badge: SlaBadgeData | null;
  /** Compact drops the remaining time, for a dense table cell. */
  compact?: boolean;
  className?: string;
}

export function SlaBadge({ badge, compact = false, className }: SlaBadgeProps) {
  const { t } = useTranslation();

  // No policy, no promise: render nothing rather than a neutral badge that implies
  // tracking exists.
  if (badge === null) return null;

  const { tone, Icon } = PRESENTATION[badge.state];
  const paused = badge.pausedAt !== null;
  const now = new Date();
  // `pausedTotalSeconds` only holds *finished* pauses: the current one has not been
  // resumed yet, so its elapsed time has to be added here or a clock paused two
  // hours ago reads "paused <1m" until somebody releases it.
  const pausedSeconds =
    badge.pausedTotalSeconds +
    (badge.pausedAt === null
      ? 0
      : Math.max(0, Math.round((now.getTime() - new Date(badge.pausedAt).getTime()) / 1000)));

  // A finished clock has a completion time, not "time remaining": rendering a
  // countdown beside "Completed" would be arithmetic about a race already over.
  const finished = badge.completedAt !== null;

  return (
    <Badge
      tone={tone}
      className={className}
      data-sla-state={badge.state}
      title={
        badge.responseMissed
          ? t('sla.responseMissed')
          : badge.responseMetAt !== null
            ? t('sla.responseMet')
            : t('sla.awaitingResponse')
      }
    >
      <Icon aria-hidden="true" className="size-3" />
      <span>{t(`sla.state.${camelState(badge.state)}`)}</span>
      {paused ? (
        <span className="opacity-80" dir="auto">
          · {t('sla.pausedFor', { duration: formatPaused(pausedSeconds) })}
        </span>
      ) : finished || compact ? null : (
        <span className="tabular-nums opacity-80" dir="auto">
          · {formatRemaining(badge.resolutionDueAt, now)}
        </span>
      )}
    </Badge>
  );
}

/**
 * The camelCase key suffix, because i18next keys cannot contain the underscore
 * style the state values use and a switch here is cheaper than a second vocabulary.
 */
function camelState(state: SlaState): string {
  switch (state) {
    case 'on_track':
      return 'onTrack';
    case 'at_risk':
      return 'atRisk';
    default:
      return state;
  }
}
