import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useRequests } from './use-requests';

import type { RequestListQuery } from './requests-api';
import type { Language } from '@/lib/direction';

import { PriorityLabel, StatusBadge } from '@/components/domain/status-badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/primitives';
import { SlaBadge } from '@/features/sla/sla-badge';
import { formatDate } from '@/lib/format';

/**
 * The request queue as a table (P5-T6, extracted in P6-T6).
 *
 * Extracted rather than duplicated: the page now decides between a table and a
 * board, and mounting both would mean two requests for one screen — one of which
 * the user never sees.
 */
export function RequestTable({
  organizationId,
  query,
  language,
}: {
  organizationId: string | undefined;
  query: RequestListQuery;
  language: Language;
}) {
  const { t } = useTranslation();
  const list = useRequests(organizationId, query);
  const rows = list.data?.data ?? [];

  if (list.isPending) {
    return (
      <Card>
        <p className="p-6 text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
      </Card>
    );
  }

  if (list.isError) {
    return (
      <Card>
        <div className="flex flex-col items-start gap-2 p-6">
          <p className="text-sm font-medium">{t('state.error')}</p>
          <Button variant="secondary" size="sm" onClick={() => void list.refetch()}>
            {t('state.retry')}
          </Button>
        </div>
      </Card>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <div className="flex flex-col items-start gap-2 p-6">
          <p className="text-sm font-medium">{t('requests.empty')}</p>
          <p className="text-sm text-[var(--color-ink-muted)]">{t('requests.emptyHint')}</p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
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
              <tr key={request.id} className="border-b border-[var(--color-border)] last:border-0">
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
                  {/*
                    The breach indicator the plan asks for in the list, inline under the
                    title rather than in its own column: a extra column would be empty
                    for every tenant that has not configured a policy, and the badge
                    already renders nothing in that case.
                  */}
                  <div className="mt-1">
                    <SlaBadge badge={request.sla ?? null} compact />
                  </div>
                </td>
                <td className="px-4 py-3">
                  <StatusBadge status={request.status} language={language} />
                </td>
                <td className="px-4 py-3">
                  <PriorityLabel priority={request.priority} language={language} />
                </td>
                <td className="px-4 py-3 text-[var(--color-ink-muted)]">{request.requesterName}</td>
                <td className="px-4 py-3 text-[var(--color-ink-muted)]">
                  {formatDate(request.createdAt, language)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
