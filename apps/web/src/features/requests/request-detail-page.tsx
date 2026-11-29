import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { requestsApi } from './requests-api';
import { useActivity, useComments, useRequest, useRequestMutations } from './use-requests';

import type { ActivityEvent, RequestComment } from './requests-api';
import type { Language } from '@/lib/direction';

import { PriorityLabel, StatusBadge } from '@/components/domain/status-badge';
import { Page } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, Input } from '@/components/ui/primitives';
import { useActiveOrganizationId, useMembership } from '@/features/auth/use-session';
import { SlaBadge } from '@/features/sla/sla-badge';
import { formatDateTime } from '@/lib/format';

const CANCEL_REASONS = [
  'duplicate',
  'no_longer_needed',
  'resolved_informally',
  'wrong_unit',
  'other',
] as const;

/**
 * One request (P5-T6): what it is, what was said, and what happened.
 *
 * The internal tab is rendered **only for staff**. The server filters internal notes
 * anyway — this is not the security boundary — but a tab that always opens empty is a
 * worse interface than no tab, and hiding it is a one-line consequence of the role
 * the membership already states.
 */
export default function RequestDetailPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;
  const { requestId } = useParams<{ requestId: string }>();

  const organizationId = useActiveOrganizationId();
  const membership = useMembership(true);
  const isStaff = (membership.data?.roles ?? []).some((role) =>
    ['org_admin', 'manager', 'technician'].includes(role.systemKey ?? ''),
  );

  const request = useRequest(organizationId, requestId);
  const comments = useComments(organizationId, requestId);
  const activity = useActivity(organizationId, requestId);
  const attachments = useQuery({
    queryKey: ['requests', organizationId ?? 'none', 'attachments', requestId ?? 'none'],
    enabled: organizationId !== undefined && requestId !== undefined,
    queryFn: () => requestsApi.attachments(organizationId as string, requestId as string),
  });

  const mutations = useRequestMutations(organizationId);
  const [commentBody, setCommentBody] = useState('');
  const [tab, setTab] = useState<'public' | 'internal'>('public');
  const [cancelReason, setCancelReason] = useState<string>('');

  if (request.isPending) {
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

  if (request.isError || request.data === undefined) {
    return (
      <Page title={t('requests.notFound')} description={t('state.errorHint')}>
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.error')}</p>
            <Button variant="secondary" size="sm" asChild>
              <Link to="/app/requests">{t('requests.backToList')}</Link>
            </Button>
          </CardContent>
        </Card>
      </Page>
    );
  }

  const row = request.data.request;
  const visibleComments = (comments.data?.data ?? []).filter(
    (comment) => isStaff || comment.visibility === 'public',
  );
  const thread = visibleComments.filter((comment) => comment.visibility === tab);

  async function submitComment(): Promise<void> {
    if (requestId === undefined || commentBody.trim() === '') return;
    await mutations.addComment.mutateAsync({
      requestId,
      body: commentBody.trim(),
      visibility: tab,
    });
    setCommentBody('');
  }

  return (
    <Page
      title={`${row.code} · ${row.title}`}
      description={`${row.requesterName} · ${formatDateTime(row.createdAt, language)}`}
      actions={
        <Button variant="ghost" asChild>
          <Link to="/app/requests">{t('requests.backToList')}</Link>
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={row.status} language={language} />
        <PriorityLabel priority={row.priority} language={language} />
        {/*
          The SLA badge sits with the status, not in a panel of its own: "how urgent is
          this" and "how much time is left" are the same question from two directions,
          and a deadline buried below the fold is a deadline nobody watches.
        */}
        <SlaBadge badge={request.data?.request.sla ?? null} />
        {row.isEmergency ? (
          <span className="text-xs font-medium text-[var(--color-danger)]">
            {t('requests.emergencyBadge')}
          </span>
        ) : null}
        {row.reopenCount > 0 ? (
          <span className="text-xs text-[var(--color-ink-muted)]">
            {t('requests.reopenedTimes', { count: row.reopenCount })}
          </span>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('requests.form.description')}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="whitespace-pre-line text-sm text-[var(--color-ink)]">{row.description}</p>
        </CardContent>
      </Card>

      {attachments.data !== undefined && attachments.data.data.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('requests.attachments')}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-wrap gap-3">
              {attachments.data.data.map((attachment) => (
                <li key={attachment.id}>
                  <img
                    src={attachment.url}
                    alt={attachment.originalName}
                    className="h-24 w-24 rounded-md border border-[var(--color-border)] object-cover"
                  />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-3">
          <CardTitle>{t('requests.comments')}</CardTitle>
          {isStaff ? (
            <div className="flex gap-1" role="tablist" aria-label={t('requests.comments')}>
              {(['public', 'internal'] as const).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={tab === value ? 'secondary' : 'ghost'}
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                >
                  {t(`requests.commentTab.${value}`)}
                </Button>
              ))}
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {thread.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('requests.noComments')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--color-border)]">
              {thread.map((comment) => (
                <li key={comment.id} className="flex flex-col gap-1 py-2">
                  <div className="flex items-center gap-2 text-xs text-[var(--color-ink-muted)]">
                    <span className="font-medium text-[var(--color-ink)]">
                      {comment.authorName}
                    </span>
                    <span>{formatDateTime(comment.createdAt, language)}</span>
                  </div>
                  <p className="text-sm text-[var(--color-ink)]">{comment.body}</p>
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span className="text-[var(--color-ink-muted)]">{t('requests.addComment')}</span>
              <Input
                value={commentBody}
                onChange={(event) => setCommentBody(event.target.value)}
                aria-label={t('requests.addComment')}
              />
            </label>
            <Button
              onClick={() => void submitComment()}
              disabled={commentBody.trim() === '' || mutations.addComment.isPending}
            >
              {t('requests.send')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('requests.timeline')}</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.isPending ? (
            <p className="text-sm text-[var(--color-ink-muted)]">{t('state.loading')}</p>
          ) : (
            <ol className="flex flex-col gap-2" data-testid="timeline">
              {(activity.data?.data ?? []).map((event) => (
                <li key={event.id} className="flex flex-wrap items-baseline gap-2 text-sm">
                  <span className="font-medium text-[var(--color-ink)]">
                    {t(`requests.event.${event.type}`, { defaultValue: event.type })}
                  </span>
                  <span className="text-xs text-[var(--color-ink-muted)]">
                    {formatDateTime(event.createdAt, language)}
                    {event.actorName !== null ? ` · ${event.actorName}` : ''}
                  </span>
                  {reasonOf(event, t) !== null ? (
                    <span className="text-xs text-[var(--color-ink-subtle)]">
                      {t('requests.reasonLabel')}: {reasonOf(event, t)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      {row.status !== 'cancelled' && row.status !== 'closed' && isStaff ? (
        <Card>
          <CardHeader>
            <CardTitle>{t('requests.actions')}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <label className="flex w-56 flex-col gap-1 text-sm">
              <span className="text-[var(--color-ink-muted)]">{t('requests.cancelReason')}</span>
              <select
                value={cancelReason}
                onChange={(event) => setCancelReason(event.target.value)}
                className="h-10 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 text-sm"
              >
                <option value="">{t('requests.chooseReason')}</option>
                {CANCEL_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {t(`requests.cancelWhy.${reason}`)}
                  </option>
                ))}
              </select>
            </label>
            <Button
              variant="danger"
              disabled={cancelReason === '' || requestId === undefined}
              onClick={() => {
                if (requestId === undefined) return;
                void mutations.cancelRequest.mutateAsync({ requestId, reason: cancelReason });
              }}
            >
              {t('requests.cancel')}
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </Page>
  );
}

/**
 * The reason a status change carried, when it carried one.
 *
 * A reason is a **code**, not prose: `response_missed` from the SLA scanner,
 * `wrong_unit` from a cancellation. Printing it raw is the same defect as an
 * untranslated label, and the browser showed `response_missed` in an Arabic
 * timeline before this. Cancellation reasons already had copy under
 * `requests.cancelWhy`; the SLA ones are added beside them, and anything without a
 * key falls back to the code so an engine-added reason is never swallowed.
 */
function reasonOf(event: ActivityEvent, t: (key: string) => string): string | null {
  const reason = event.data['reason'];
  if (typeof reason !== 'string') return null;

  const key = `requests.reason.${reason}`;
  const translated = t(key);
  return translated === key ? reason : translated;
}

/** Kept for the type import used above; comments render through `RequestComment`. */
export type { RequestComment };
