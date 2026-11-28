import { Ban, CheckCircle2, Loader, CircleDot, PauseCircle } from 'lucide-react';

import type { WorkOrderStatus } from './work-orders-api';
import type { Language } from '@/lib/direction';
import type { ReactNode } from 'react';

import { Badge, type BadgeProps } from '@/components/ui/badge';

/**
 * Work-order status presentation.
 *
 * Kept beside the request's badge rather than inside it: a work order and a
 * request are different lifecycles (a request has eight statuses, an order five),
 * and merging them into one map would invite a request status onto an order. Both
 * follow the same rule though — colour, icon, and word together, never colour alone.
 *
 * `waiting_parts` is deliberately not `assigned`-coloured: a paused job looks
 * identical to a queued one otherwise, which is exactly the distinction a
 * technician opens this screen to see.
 */
interface Presentation {
  tone: NonNullable<BadgeProps['tone']>;
  icon: ReactNode;
  en: string;
  ar: string;
}

const PRESENTATION: Record<WorkOrderStatus, Presentation> = {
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
  completed: {
    tone: 'resolved',
    icon: <CheckCircle2 aria-hidden="true" />,
    en: 'Completed',
    ar: 'مكتمل',
  },
  cancelled: {
    tone: 'danger',
    icon: <Ban aria-hidden="true" />,
    en: 'Cancelled',
    ar: 'ملغي',
  },
};

/** The label alone, for a `<select>` or a heading that cannot hold a component. */
export function workOrderStatusLabel(status: WorkOrderStatus, language: Language): string {
  const presentation = PRESENTATION[status];
  return language === 'ar' ? presentation.ar : presentation.en;
}

export function WorkOrderStatusBadge({
  status,
  language,
}: {
  status: WorkOrderStatus;
  language: Language;
}) {
  const presentation = PRESENTATION[status];

  return (
    <Badge tone={presentation.tone}>
      {presentation.icon}
      <span>{language === 'ar' ? presentation.ar : presentation.en}</span>
    </Badge>
  );
}
