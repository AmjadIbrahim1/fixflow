import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { RequestBoard } from './kanban/request-board';
import { RequestForm } from './request-form';
import { RequestTable } from './request-table';

import type { RequestPriority, RequestStatus } from './requests-api';
import type { Language } from '@/lib/direction';

import { priorityLabel, statusLabel } from '@/components/domain/status-badge';
import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Card, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';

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
 * The request queue (P5-T6), as a table or a board (P6-T6).
 *
 * The filters live in the **URL**, not in component state: a manager who filters to
 * "critical, in progress", finds a request, and sends the link to a colleague has
 * sent the filter too. It also makes the browser's back button work, which is the
 * cheapest usability test there is.
 *
 * The view lives there for the same reason, and **the board drops the status
 * filter**: its columns *are* the status axis, so keeping a status filter would
 * leave one column full and five empty with no visible cause.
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
  const view = params.get('view') === 'board' ? 'board' : 'table';

  const [dialogOpen, setDialogOpen] = useState(false);

  function setFilter(key: string, value: string): void {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  }

  function setView(next: 'table' | 'board'): void {
    const updated = new URLSearchParams(params);
    if (next === 'table') {
      updated.delete('view');
    } else {
      updated.set('view', 'board');
      updated.delete('status');
    }
    setParams(updated, { replace: true });
  }

  const sharedQuery = {
    ...(priority !== null ? { priority } : {}),
    ...(q !== '' ? { q } : {}),
    ...(mine ? { mine } : {}),
  };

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
      <Card>
        <div className="flex flex-wrap items-end gap-3 p-4">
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

          {view === 'table' ? (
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
          ) : null}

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

          <div
            role="group"
            aria-label={t('requests.view.label')}
            className="ms-auto flex gap-1 pb-1"
          >
            {(['table', 'board'] as const).map((value) => (
              <Button
                key={value}
                size="sm"
                variant={view === value ? 'secondary' : 'ghost'}
                aria-pressed={view === value}
                onClick={() => setView(value)}
              >
                {t(`requests.view.${value}`)}
              </Button>
            ))}
          </div>
        </div>
      </Card>

      {view === 'board' ? (
        <RequestBoard organizationId={organizationId} query={sharedQuery} />
      ) : (
        <RequestTable
          organizationId={organizationId}
          query={{ ...sharedQuery, ...(status !== null ? { status } : {}) }}
          language={language}
        />
      )}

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
          }}
        />
      </Dialog>
    </Page>
  );
}
