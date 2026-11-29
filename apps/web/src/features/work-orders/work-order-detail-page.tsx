import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { useWorkOrder, useWorkOrderMutations } from './use-work-orders';
import { WorkOrderStatusBadge } from './work-order-status';

import type { WorkOrderStatusAction } from './work-orders-api';
import type { Language } from '@/lib/direction';

import { PriorityLabel } from '@/components/domain/status-badge';
import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId, useMembership } from '@/features/auth/use-session';
import { SlaBadge } from '@/features/sla/sla-badge';
import { formatDateTime } from '@/lib/format';

/**
 * The actions a person can take on a job, in the order a job is worked.
 *
 * `cancelled` is absent on purpose: cancelling a work order is a dispatcher
 * decision, and the API refuses it for anyone without `request.assign`. Rendering
 * a button that can only fail is worse than not rendering it.
 */
const STATUS_ACTIONS: WorkOrderStatusAction[] = ['in_progress', 'waiting_parts', 'completed'];

/** Roles whose shipped grants include the work-order permissions. */
const EXECUTOR_ROLES = ['org_admin', 'manager', 'technician'];

/**
 * One work order (P6-T5): the report, the checklist, the time, and the evidence.
 *
 * Every action is guarded twice. The buttons are disabled here for a role that
 * cannot act — a person should not be invited to press something that will be
 * refused — and the server still checks the permission and the assignment on every
 * call (edge Q23). The disabling is a courtesy, not the boundary.
 */
export default function WorkOrderDetailPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;
  const { workOrderId } = useParams<{ workOrderId: string }>();

  const organizationId = useActiveOrganizationId();
  const membership = useMembership(true);
  const canExecute = (membership.data?.roles ?? []).some((role) =>
    EXECUTOR_ROLES.includes(role.systemKey ?? ''),
  );

  const detail = useWorkOrder(organizationId, workOrderId);
  const mutations = useWorkOrderMutations(organizationId);

  const [minutes, setMinutes] = useState('');
  const [note, setNote] = useState('');
  const [minutesError, setMinutesError] = useState<string | null>(null);
  const [newStep, setNewStep] = useState('');

  if (detail.isPending) {
    return (
      <Page title={t('state.loading')}>
        <Card>
          <CardContent className="p-6 text-sm text-[var(--color-ink-muted)]">
            {t('state.loading')}
          </CardContent>
        </Card>
      </Page>
    );
  }

  if (detail.isError || detail.data === undefined) {
    return (
      <Page title={t('workOrders.notFound')} description={t('state.errorHint')}>
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.error')}</p>
            <Button variant="secondary" size="sm" asChild>
              <Link to="/app/work-orders">{t('workOrders.backToList')}</Link>
            </Button>
          </CardContent>
        </Card>
      </Page>
    );
  }

  const { workOrder, request } = detail.data;
  const closed = workOrder.status === 'completed' || workOrder.status === 'cancelled';
  const actionsDisabled = !canExecute || closed;

  async function submitLog(): Promise<void> {
    const value = Number(minutes);
    if (workOrderId === undefined) return;

    if (!Number.isInteger(value) || value < 1) {
      setMinutesError(t('workOrders.workLog.invalidMinutes'));
      return;
    }

    setMinutesError(null);
    await mutations.addLog.mutateAsync({ workOrderId, minutes: value, note: note.trim() });
    setMinutes('');
    setNote('');
  }

  return (
    <Page
      title={workOrder.title}
      description={`${workOrder.requestCode} · ${formatDateTime(workOrder.createdAt, language)}`}
      actions={
        <Button variant="ghost" asChild>
          <Link to="/app/work-orders">{t('workOrders.backToList')}</Link>
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <WorkOrderStatusBadge status={workOrder.status} language={language} />
        <PriorityLabel priority={workOrder.requestPriority} language={language} />
        <span className="text-xs text-[var(--color-ink-muted)]">
          {t('workOrders.tasksProgress', {
            done: workOrder.tasksDone,
            total: workOrder.taskCount,
          })}
        </span>
      </div>

      <Card>
        <CardHeader className="flex-row items-baseline justify-between gap-3">
          <CardTitle>{t('workOrders.detail.request')}</CardTitle>
          <Link
            to={`/app/requests/${request.id}`}
            className="text-xs text-[var(--color-primary)] underline-offset-4 hover:underline"
          >
            {t('workOrders.requestLink')}
          </Link>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="whitespace-pre-line text-sm text-[var(--color-ink)]">
            {request.description}
          </p>
          <p className="text-xs text-[var(--color-ink-muted)]">
            {t('workOrders.detail.requester')}: {request.requesterName}
          </p>
          {/* The promise, on the screen where the technician decides what to do
              next — the slot P6-T5 reserved and P7 filled. */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--color-ink-subtle)]">
              {t('workOrders.detail.sla')}
            </span>
            <SlaBadge badge={request.sla ?? null} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('workOrders.checklist.title')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {workOrder.tasks.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">
              {t('workOrders.checklist.empty')}
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-border)]">
              {workOrder.tasks.map((task) => (
                <li key={task.id} className="flex items-center gap-3 py-2">
                  <input
                    type="checkbox"
                    id={`task-${task.id}`}
                    checked={task.done}
                    disabled={actionsDisabled || mutations.toggleTask.isPending}
                    aria-label={t('workOrders.checklist.toggle', { label: task.label })}
                    onChange={(event) => {
                      if (workOrderId === undefined) return;
                      void mutations.toggleTask.mutateAsync({
                        workOrderId,
                        taskId: task.id,
                        done: event.target.checked,
                      });
                    }}
                  />
                  <label
                    htmlFor={`task-${task.id}`}
                    className={`text-sm ${
                      task.done
                        ? 'text-[var(--color-ink-muted)] line-through'
                        : 'text-[var(--color-ink)]'
                    }`}
                  >
                    {task.label}
                  </label>
                </li>
              ))}
            </ul>
          )}

          {actionsDisabled ? null : (
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (workOrderId === undefined || newStep.trim() === '') return;
                void mutations.addTask
                  .mutateAsync({ workOrderId, label: newStep.trim() })
                  .then(() => setNewStep(''));
              }}
            >
              <label className="flex flex-1 flex-col gap-1 text-sm">
                <span className="text-[var(--color-ink-muted)]">
                  {t('workOrders.checklist.newLabel')}
                </span>
                <Input
                  value={newStep}
                  onChange={(event) => setNewStep(event.target.value)}
                  aria-label={t('workOrders.checklist.newLabel')}
                />
              </label>
              <Button type="submit" variant="secondary" disabled={newStep.trim() === ''}>
                {t('workOrders.checklist.add')}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('workOrders.workLog.title')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {workOrder.logs.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('workOrders.workLog.empty')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-border)]">
              {workOrder.logs.map((log) => (
                <li key={log.id} className="flex flex-wrap items-baseline gap-2 py-2 text-sm">
                  <span className="font-medium text-[var(--color-ink)]">
                    {t('workOrders.workLog.entry', { minutes: log.minutes })}
                  </span>
                  <span className="text-xs text-[var(--color-ink-muted)]">
                    {log.authorName} · {formatDateTime(log.createdAt, language)}
                  </span>
                  {log.note !== null ? (
                    <span className="w-full text-sm text-[var(--color-ink)]">{log.note}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {actionsDisabled ? null : (
            <form
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                void submitLog();
              }}
            >
              <label className="flex w-32 flex-col gap-1 text-sm">
                <span className="text-[var(--color-ink-muted)]">
                  {t('workOrders.workLog.minutes')}
                </span>
                <Input
                  type="number"
                  min={1}
                  max={1440}
                  value={minutes}
                  invalid={minutesError !== null}
                  onChange={(event) => {
                    setMinutes(event.target.value);
                    setMinutesError(null);
                  }}
                  aria-label={t('workOrders.workLog.minutes')}
                />
              </label>
              <label className="flex flex-1 flex-col gap-1 text-sm">
                <span className="text-[var(--color-ink-muted)]">
                  {t('workOrders.workLog.note')}
                </span>
                <Input
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  aria-label={t('workOrders.workLog.note')}
                />
              </label>
              <Button type="submit" disabled={mutations.addLog.isPending}>
                {t('workOrders.workLog.add')}
              </Button>
            </form>
          )}

          {minutesError !== null ? (
            <p role="alert" className="text-xs text-[var(--color-danger)]">
              {minutesError}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {actionsDisabled ? null : (
        <Card>
          <CardHeader>
            <CardTitle>{t('workOrders.photos.title')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={t('workOrders.photos.add')}
              disabled={mutations.attachPhoto.isPending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file === undefined) return;
                void mutations.attachPhoto
                  .mutateAsync({ requestId: request.id, file })
                  .catch(() => undefined);
              }}
            />
            {mutations.attachPhoto.isPending ? (
              <p className="text-xs text-[var(--color-ink-muted)]">
                {t('workOrders.photos.uploading')}
              </p>
            ) : null}
            {mutations.attachPhoto.isError ? (
              <p role="alert" className="text-xs text-[var(--color-danger)]">
                {t('workOrders.photos.failed')}
              </p>
            ) : null}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t('workOrders.actions.title')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {STATUS_ACTIONS.map((action) => (
              <Button
                key={action}
                variant={action === 'completed' ? 'primary' : 'secondary'}
                disabled={actionsDisabled || mutations.setStatus.isPending}
                onClick={() => {
                  if (workOrderId === undefined) return;
                  void mutations.setStatus.mutateAsync({ workOrderId, status: action });
                }}
              >
                {t(`workOrders.actions.${action}`)}
              </Button>
            ))}
          </div>

          {!canExecute ? (
            <p className="text-xs text-[var(--color-ink-muted)]">
              {t('workOrders.actions.noPermission')}
            </p>
          ) : null}
        </CardContent>
      </Card>
    </Page>
  );
}
