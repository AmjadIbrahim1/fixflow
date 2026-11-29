import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useMyWorkOrders } from './use-work-orders';
import { groupWorkOrders, isOverdue } from './work-order-grouping';
import { WorkOrderStatusBadge } from './work-order-status';

import type { WorkOrderGroup, WorkOrderGroupKey } from './work-order-grouping';
import type { WorkOrderSummary } from './work-orders-api';
import type { Language } from '@/lib/direction';

import { PriorityLabel } from '@/components/domain/status-badge';
import { Page } from '@/components/layout/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { SlaBadge } from '@/features/sla/sla-badge';
import { formatDateTime, formatDeadline } from '@/lib/format';

const GROUP_ORDER: WorkOrderGroupKey[] = ['overdue', 'inProgress', 'scheduled', 'done'];

/**
 * The technician's workspace (P6-T5).
 *
 * "What do I do next?" is a different question from "what is the board doing?", so
 * this screen reads `GET /me/work-orders` — the server decides what *mine* means,
 * and the answer does not depend on a client-sent flag. The list is a stack of
 * cards rather than a table: the plan names a mobile-first layout for technicians,
 * who read this on a phone in a plant room, and six columns of table do not survive
 * a 390 px screen.
 */
export default function WorkOrdersPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;
  const organizationId = useActiveOrganizationId();

  const list = useMyWorkOrders(organizationId);
  const rows = list.data?.data ?? [];
  const groups = groupWorkOrders(rows, new Date());
  const total = rows.length;

  return (
    <Page title={t('nav.myWork')} description={t('workOrders.description')}>
      {list.isPending ? (
        <Card>
          <CardContent className="p-6 text-sm text-[var(--color-ink-muted)]">
            {t('state.loading')}
          </CardContent>
        </Card>
      ) : list.isError ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium">{t('state.error')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.errorHint')}</p>
            <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
              {t('state.retry')}
            </Button>
          </CardContent>
        </Card>
      ) : total === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium">{t('workOrders.empty')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('workOrders.emptyHint')}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {GROUP_ORDER.map((key) => (
            <GroupSection key={key} groupKey={key} rows={groups[key]} language={language} />
          ))}
        </div>
      )}
    </Page>
  );
}

/**
 * One urgency group.
 *
 * Declared at module scope, not inside `WorkOrdersPage`: a component created during
 * render is a new type on every render, so React remounts its subtree and any focus
 * or input state inside it is lost.
 */
function GroupSection({
  groupKey,
  rows,
  language,
}: {
  groupKey: WorkOrderGroupKey;
  rows: WorkOrderGroup[WorkOrderGroupKey];
  language: Language;
}) {
  const { t } = useTranslation();

  if (rows.length === 0) return null;

  return (
    <section
      className="flex flex-col gap-2"
      data-testid={`group-${groupKey}`}
      aria-labelledby={`group-${groupKey}-heading`}
    >
      <div className="flex items-center gap-2">
        <h2
          id={`group-${groupKey}-heading`}
          className="text-sm font-semibold text-[var(--color-ink)]"
        >
          {t(`workOrders.group.${groupKey}`)}
        </h2>
        <Badge tone="neutral">{rows.length}</Badge>
      </div>

      <ul className="flex flex-col gap-2">
        {rows.map((order) => (
          <li key={order.id}>
            <WorkOrderCard order={order} language={language} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function WorkOrderCard({ order, language }: { order: WorkOrderSummary; language: Language }) {
  const { t } = useTranslation();
  const overdue = isOverdue(order, new Date());

  return (
    <Card className="transition-colors hover:border-[var(--color-border-strong)]">
      <CardContent className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            to={`/app/work-orders/${order.id}`}
            className="font-medium text-[var(--color-primary)] underline-offset-4 hover:underline"
          >
            {order.title}
          </Link>
          <span className="truncate text-xs text-[var(--color-ink-muted)]">
            {order.requestCode} · {order.requestTitle}
          </span>
          <span className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-ink-muted)]">
            <PriorityLabel priority={order.requestPriority} language={language} />
            <span>
              {t('workOrders.tasksProgress', {
                done: order.tasksDone,
                total: order.taskCount,
              })}
            </span>
            {/*
              The request's promise, not the work order's schedule. A technician
              deciding what to do next needs to know which job is about to break a
              deadline — `scheduledAt` below is the plan, which can be later than
              the promise and is therefore the wrong number to sort by.
            */}
            <SlaBadge badge={order.sla ?? null} compact />
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:flex-col sm:items-end">
          <WorkOrderStatusBadge status={order.status} language={language} />
          {order.scheduledAt !== null ? (
            <span
              className={`text-xs ${
                overdue ? 'font-medium text-[var(--color-danger)]' : 'text-[var(--color-ink-muted)]'
              }`}
            >
              {formatDeadline(order.scheduledAt, language)}
            </span>
          ) : (
            <span className="text-xs text-[var(--color-ink-subtle)]">
              {formatDateTime(order.createdAt, language)}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
