import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';

import { RequestForm } from './request-form';
import { useRequests } from './use-requests';

import type { RequestPriority, RequestStatus } from './requests-api';
import type { Language } from '@/lib/direction';

import {
  PriorityLabel,
  StatusBadge,
  priorityLabel,
  statusLabel,
} from '@/components/domain/status-badge';
import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';
import { formatDate } from '@/lib/format';

const STATUSES: RequestStatus[] = [
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
  'resolved',
  'closed',
  'rejected',
  'cancelled',
];

const PRIORITIES: RequestPriority[] = ['low', 'medium', 'high', 'critical'];

/**
 * The request queue (P5-T6).
 *
 * The filters live in the **URL**, not in component state: a manager who filters to
 * "critical, in progress", finds a request, and sends the link to a colleague has
 * sent the filter too. It also makes the browser's back button work, which is the
 * cheapest usability test there is.
 */
export default function RequestsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;
  const organizationId = useActiveOrganizationId();

  const [params, setParams] = useSearchParams();
  const status = params.get('status') as RequestStatus | null;
  const priority = params.get('priority') as RequestPriority | null;
  const q = params.get('q') ?? '';
  const mine = params.get('mine') === 'true';

  const list = useRequests(organizationId, {
    ...(status !== null ? { status } : {}),
    ...(priority !== null ? { priority } : {}),
    ...(q !== '' ? { q } : {}),
    ...(mine ? { mine } : {}),
  });

  const [dialogOpen, setDialogOpen] = useState(false);

  function setFilter(key: string, value: string): void {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  const rows = list.data?.data ?? [];

  return (
    <Page
      title={t('nav.requests')}
      description={t('requests.description')}
      actions={
        <Button onClick={() => setDialogOpen(true)} disabled={organizationId === undefined}>
          <Plus aria-hidden="true" />
          {t('requests.new')}
        </Button>
      }
    >
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-[var(--color-border)] p-4">
          <label className="flex flex-1 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('actions.search')}</span>
            <Input
              defaultValue={q}
              placeholder={t('requests.searchPlaceholder')}
              aria-label={t('requests.searchPlaceholder')}
              onKeyDown={(event) => {
                if (event.key === 'Enter') setFilter('q', event.currentTarget.value.trim());
              }}
              onBlur={(event) => setFilter('q', event.currentTarget.value.trim())}
            />
          </label>

          <label className="flex w-44 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('requests.filter.status')}</span>
            <select
              value={status ?? ''}
              onChange={(event) => setFilter('status', event.target.value)}
              className="h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm"
            >
              <option value="">{t('requests.filter.any')}</option>
              {STATUSES.map((value) => (
                <option key={value} value={value}>
                  {statusLabel(value, language)}
                </option>
              ))}
            </select>
          </label>

          <label className="flex w-40 flex-col gap-1 text-sm">
            <span className="text-[var(--color-ink-muted)]">{t('requests.filter.priority')}</span>
            <select
              value={priority ?? ''}
              onChange={(event) => setFilter('priority', event.target.value)}
              className="h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm"
            >
              <option value="">{t('requests.filter.any')}</option>
              {PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {priorityLabel(value, language)}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={mine}
              onChange={(event) => setFilter('mine', event.target.checked ? 'true' : '')}
            />
            {t('requests.filter.mine')}
          </label>
        </div>

        {list.isPending ? (
          <p className="p-6 text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
        ) : list.isError ? (
          <div className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium">{t('state.error')}</p>
            <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
              {t('state.retry')}
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-start gap-2 p-6">
            <p className="text-sm font-medium">{t('requests.empty')}</p>
            <p className="text-sm text-[var(--color-ink-muted)]">{t('requests.emptyHint')}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)]">
                  {[
                    t('requests.column.code'),
                    t('requests.form.title'),
                    t('requests.filter.status'),
                    t('requests.filter.priority'),
                    t('requests.column.requester'),
                    t('properties.createdAt'),
                  ].map((heading) => (
                    <th
                      key={heading}
                      scope="col"
                      className="px-4 py-2 text-start text-xs font-medium text-[var(--color-ink-muted)]"
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((request) => (
                  <tr
                    key={request.id}
                    className="border-b border-[var(--color-border)] last:border-0"
                  >
                    <td className="px-4 py-3 font-mono text-xs">{request.code}</td>
                    <td className="px-4 py-3">
                      <Link
                        to={`/app/requests/${request.id}`}
                        className="font-medium text-[var(--color-primary)] underline-offset-4 hover:underline"
                      >
                        {request.title}
                      </Link>
                      {request.isEmergency ? (
                        <span className="ms-2 text-xs font-medium text-[var(--color-danger)]">
                          {t('requests.emergencyBadge')}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={request.status} language={language} />
                    </td>
                    <td className="px-4 py-3">
                      <PriorityLabel priority={request.priority} language={language} />
                    </td>
                    <td className="px-4 py-3 text-[var(--color-ink-muted)]">
                      {request.requesterName}
                    </td>
                    <td className="px-4 py-3 text-[var(--color-ink-muted)]">
                      {formatDate(request.createdAt, language)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={t('requests.new')}
        description={t('requests.form.hint')}
      >
        <RequestForm
          onCancel={() => setDialogOpen(false)}
          onCreated={() => {
            setDialogOpen(false);
            void list.refetch();
          }}
        />
      </Dialog>
    </Page>
  );
}
