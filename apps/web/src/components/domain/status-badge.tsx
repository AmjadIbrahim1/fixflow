import {
  Ban,
  CircleDot,
  Clock,
  Loader,
  PauseCircle,
  CheckCircle2,
  Lock,
  XCircle,
} from 'lucide-react';

import type { ReactNode } from 'react';

import { Badge, type BadgeProps } from '@/components/ui/badge';

/**
 * Request status.
 *
 * Values match the database and API exactly; presentation lives here so a
 * status added to the domain forces a compile error at this switch rather than
 * rendering as an untranslated string.
 */
export type RequestStatus =
  | 'pending'
  | 'assigned'
  | 'in_progress'
  | 'waiting_parts'
  | 'resolved'
  | 'closed'
  | 'rejected'
  | 'cancelled';

export type Priority = 'low' | 'medium' | 'high' | 'critical';

interface StatusPresentation {
  tone: NonNullable<BadgeProps['tone']>;
  icon: ReactNode;
  en: string;
  ar: string;
}

/**
 * The label a badge shows, for places that cannot render the badge itself.
 *
 * A `<select>` option holds text, not a component, so the queue's filter needs the
 * same words the badge uses. Exporting this keeps **one** vocabulary: adding a
 * status still fails to compile here first, and a filter can never disagree with the
 * badge beside it.
 */
export function statusLabel(status: RequestStatus, language: 'ar' | 'en'): string {
  const presentation = STATUS_PRESENTATION[status];
  return language === 'ar' ? presentation.ar : presentation.en;
}

/** The same, for priorities. */
export function priorityLabel(priority: Priority, language: 'ar' | 'en'): string {
  const presentation = PRIORITY_PRESENTATION[priority];
  return language === 'ar' ? presentation.ar : presentation.en;
}

/**
 * Status appearance.
 *
 * Every entry pairs a colour with an icon *and* a label. Colour alone is not an
 * accessible signal — for a colour-blind operator, or in a printed queue, the
 * icon and word are what carry the meaning.
 *
 * Each status gets its own tone rather than a shared "done" tone: `resolved` and
 * `closed` differ in what still needs to happen (a resolved job awaits the
 * resident's confirmation; a closed one is finished), and a queue that paints
 * them the same colour hides that distinction.
 */
const STATUS_PRESENTATION: Record<RequestStatus, StatusPresentation> = {
  pending: {
    tone: 'pending',
    icon: <Clock aria-hidden="true" />,
    en: 'Pending review',
    ar: 'بانتظار المراجعة',
  },
  assigned: {
    tone: 'assigned',
    icon: <CircleDot aria-hidden="true" />,
    en: 'Assigned',
    ar: 'مُسند',
  },
  in_progress: {
    tone: 'progress',
    icon: <Loader aria-hidden="true" />,
    en: 'In progress',
    ar: 'جارٍ التنفيذ',
  },
  waiting_parts: {
    tone: 'warning',
    icon: <PauseCircle aria-hidden="true" />,
    en: 'Waiting for parts',
    ar: 'بانتظار قطع الغيار',
  },
  resolved: {
    tone: 'resolved',
    icon: <CheckCircle2 aria-hidden="true" />,
    en: 'Resolved',
    ar: 'تم الحل',
  },
  closed: {
    tone: 'success',
    icon: <Lock aria-hidden="true" />,
    en: 'Closed',
    ar: 'مغلق',
  },
  rejected: {
    tone: 'danger',
    icon: <XCircle aria-hidden="true" />,
    en: 'Rejected',
    ar: 'مرفوض',
  },
  /**
   * Withdrawn by the requester (or a manager) with a reason from the fixed list.
   *
   * Distinct from `rejected` on purpose: one says "we will not do this", the other
   * says "you took it back". They share a colour because both are dead ends, but the
   * word and the icon differ — which is the part that carries the meaning.
   */
  cancelled: {
    tone: 'danger',
    icon: <Ban aria-hidden="true" />,
    en: 'Cancelled',
    ar: 'ملغي',
  },
};

const PRIORITY_PRESENTATION: Record<
  Priority,
  { en: string; ar: string; text: string; dot: string }
> = {
  low: {
    en: 'Low',
    ar: 'منخفضة',
    text: 'text-[var(--color-priority-low)]',
    dot: 'bg-[var(--color-priority-low)]',
  },
  medium: {
    en: 'Medium',
    ar: 'متوسطة',
    text: 'text-[var(--color-priority-medium)]',
    dot: 'bg-[var(--color-priority-medium)]',
  },
  high: {
    en: 'High',
    ar: 'عالية',
    text: 'text-[var(--color-priority-high)]',
    dot: 'bg-[var(--color-priority-high)]',
  },
  critical: {
    en: 'Critical',
    ar: 'حرجة',
    text: 'text-[var(--color-priority-critical)]',
    dot: 'bg-[var(--color-priority-critical)]',
  },
};

export interface StatusBadgeProps {
  status: RequestStatus;
  language: 'ar' | 'en';
  className?: string;
}

/** Renders a request status as a tinted badge with an icon and a translated label. */
export function StatusBadge({ status, language, className }: StatusBadgeProps) {
  const presentation = STATUS_PRESENTATION[status];

  return (
    <Badge tone={presentation.tone} className={className}>
      {presentation.icon}
      <span>{language === 'ar' ? presentation.ar : presentation.en}</span>
    </Badge>
  );
}

export interface PriorityLabelProps {
  priority: Priority;
  language: 'ar' | 'en';
  className?: string;
}

/**
 * Renders a priority as text.
 *
 * Not a badge: priority is secondary information that repeats on every row, and
 * seven tinted badges per table would compete with the status that actually
 * drives the workflow. A coloured dot plus the word keeps it scannable.
 */
export function PriorityLabel({ priority, language, className }: PriorityLabelProps) {
  const presentation = PRIORITY_PRESENTATION[priority];

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${className ?? ''}`}>
      <span aria-hidden="true" className={`size-2 rounded-full ${presentation.dot}`} />
      <span className={presentation.text}>
        {language === 'ar' ? presentation.ar : presentation.en}
      </span>
    </span>
  );
}
