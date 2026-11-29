import { Settings2 } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { SlaBadge } from './sla-badge';
import { useOverdueQueue } from './use-sla';

import type { RequestStatus as BadgeStatus, Priority } from '@/components/domain/status-badge';

import { PriorityLabel, StatusBadge } from '@/components/domain/status-badge';
import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/primitives';
import { useActiveOrganizationId } from '@/features/auth/use-session';

/**
 * The overdue queue (P7-T5).
 *
 * A dispatcher's screen: everything whose service level needs attention, most urgent
 * first, with the badge explaining *why* it is here. It is not a second request list —
 * the filters, the search, and the paging all live on `/app/requests`. This answers one
 * question ("what is late?") and answers only that.
 *
 * The empty state is a statement, not an apology: "every open request is still inside
 * its target" is the good news, and a blank table would read as a failed load.
 */
export default function SlaOverduePage() {
  const { t, i18n } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const queue = useOverdueQueue(organizationId);
  // Read once, at the top: the badge components take a language prop rather than
  // reading i18n themselves, and calling a hook inside the `.map` below would break
  // the rules of hooks.
  const language = i18n.language.startsWith('ar') ? 'ar' : 'en';

  const rows = useMemo(() => queue.data?.data ?? [], [queue.data]);

  return (
    <Page
      title={t('sla.overdue.title')}
      description={t('sla.overdue.description')}
      actions={
        // The queue shows the consequences; the policy screen is where they are set.
        // Linked from here because a dispatcher who sees three breaches in a row is
        // the person with the reason to change the target — and burying that behind a
        // typed URL is how it never happens.
        <Button variant="secondary" asChild>
          <Link to="/app/sla/policies">
            <Settings2 aria-hidden="true" className="size-4" />
            {t('sla.policiesLink')}
          </Link>
        </Button>
      }
    >
      <Card>
        {queue.isPending ? (
          // A skeleton rather than a spinner: the table's height staying put is what
          // stops the page from jumping when the answer arrives.
          <div className="space-y-2 p-4" aria-busy="true">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="h-10 animate-pulse rounded-md bg-[var(--color-surface-raised)]"
              />
            ))}
          </div>
        ) : queue.isError ? (
          <p className="p-6 text-sm text-[var(--color-danger)]">{t('state.error')}</p>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium">{t('sla.overdue.empty')}</p>
            <p className="mt-1 text-xs text-[var(--color-ink-muted)]">
              {t('sla.overdue.emptyHint')}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--color-border)] text-start text-xs text-[var(--color-ink-muted)]">
                  <th className="px-4 py-2 text-start font-medium">{t('sla.overdue.code')}</th>
                  <th className="px-4 py-2 text-start font-medium">{t('sla.overdue.request')}</th>
                  <th className="px-4 py-2 text-start font-medium">{t('sla.overdue.priority')}</th>
                  <th className="px-4 py-2 text-start font-medium">{t('sla.overdue.status')}</th>
                  <th className="px-4 py-2 text-start font-medium">{t('sla.overdue.sla')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.requestId}
                    className="border-b border-[var(--color-border)] last:border-0"
                  >
                    <td className="px-4 py-2 font-mono text-xs" dir="auto">
                      {row.requestCode}
                    </td>
                    <td className="px-4 py-2">
                      {/*
                        `dir="auto"` on the title: a resident may have typed Arabic into
                        an English-language page, and the row must not reorder itself.
                      */}
                      <span dir="auto">{row.requestTitle}</span>
                    </td>
                    <td className="px-4 py-2">
                      <PriorityLabel
                        priority={row.requestPriority as Priority}
                        language={language}
                      />
                    </td>
                    <td className="px-4 py-2">
                      <StatusBadge status={row.requestStatus as BadgeStatus} language={language} />
                    </td>
                    <td className="px-4 py-2">
                      <SlaBadge badge={row.sla} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </Page>
  );
}
