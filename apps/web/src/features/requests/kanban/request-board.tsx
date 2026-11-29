import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { GripVertical } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useRequestMutations, useRequests } from '../use-requests';

import type {
  RequestListQuery,
  RequestStatus,
  RequestStatusTarget,
  RequestSummary,
} from '../requests-api';
import type { Language } from '@/lib/direction';

import { PriorityLabel, statusLabel } from '@/components/domain/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/primitives';
import { errorMessageKey } from '@/features/auth/api-error-message';
import { SlaBadge } from '@/features/sla/sla-badge';
import { isApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';

/**
 * The columns a dispatcher works in (P6-T6).
 *
 * Eight statuses exist, but a board is a *working* surface: `rejected` and
 * `cancelled` are dead ends, so they are not columns anybody drags into. They stay
 * visible in the table and on every detail page.
 */
const BOARD_COLUMNS: readonly RequestStatus[] = [
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
  'resolved',
  'closed',
];

/** The statuses this board can move a request to (all but `cancelled`). */
const MOVE_TARGETS: readonly RequestStatusTarget[] = BOARD_COLUMNS.filter(
  (status): status is RequestStatusTarget => status !== 'cancelled',
);

/** The server's ceiling on one page. */
const BOARD_LIMIT = 100;

/**
 * The request queue as a board.
 *
 * Two decisions shape it:
 *
 *  1. **The move is optimistic and reversible.** A card lands where the person put
 *     it, and the status table on the server has the last word: an illegal move
 *     rolls the card back and says why. Asking the server before drawing the card
 *     would add a round trip to every drag, and a board that lags the hand reads as
 *     broken.
 *  2. **Drag is never the only way to move a card.** Each card carries a status
 *     select — the keyboard and screen-reader path the plan asks for — and it is
 *     the same mutation, so the two cannot disagree.
 */
export function RequestBoard({
  organizationId,
  query,
}: {
  organizationId: string | undefined;
  query: RequestListQuery;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language as Language;

  const list = useRequests(organizationId, { ...query, limit: BOARD_LIMIT });
  const mutations = useRequestMutations(organizationId);

  const sensors = useSensors(
    // A few pixels before a drag starts, so a click on a link inside a card is
    // still a click.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const rows = list.data?.data ?? [];
  const [moveError, setMoveError] = useState<string | null>(null);

  function move(requestId: string, status: RequestStatusTarget, version: number): void {
    setMoveError(null);
    mutations.moveRequest.mutate(
      { requestId, status, version },
      { onError: (error) => setMoveError(t(moveErrorMessageKey(error))) },
    );
  }

  function onDragEnd(event: DragEndEvent): void {
    const overId = event.over?.id;
    if (overId === undefined) return;

    const row = rows.find((candidate) => candidate.id === String(event.active.id));
    if (row === undefined || row.status === overId) return;

    const target = MOVE_TARGETS.find((status) => status === overId);
    if (target === undefined) return;

    move(row.id, target, row.version);
  }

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
          <p className="text-sm font-medium">{t('requests.board.empty')}</p>
          <p className="text-sm text-[var(--color-ink-muted)]">{t('requests.emptyHint')}</p>
        </div>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {/*
        An inline alert rather than a toast: a refused move is a state the person
        has to understand ("this column is not reachable from here"), so it stays
        until the next attempt instead of disappearing after a few seconds.
      */}
      {moveError !== null ? (
        <p
          role="alert"
          className="rounded-md border border-[var(--color-danger)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          {moveError}
        </p>
      ) : null}

      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div className="grid grid-flow-col auto-cols-[minmax(15rem,1fr)] gap-3 overflow-x-auto pb-2">
          {BOARD_COLUMNS.map((status) => (
            <BoardColumn
              key={status}
              status={status}
              rows={rows.filter((row) => row.status === status)}
              language={language}
              disabled={mutations.moveRequest.isPending}
              onMove={move}
            />
          ))}
        </div>
      </DndContext>

      {list.data?.nextCursor !== null && list.data?.nextCursor !== undefined ? (
        <p className="text-xs text-[var(--color-ink-subtle)]">
          {t('requests.board.capped', { count: BOARD_LIMIT })}
        </p>
      ) : null}
    </div>
  );
}

function BoardColumn({
  status,
  rows,
  language,
  disabled,
  onMove,
}: {
  status: RequestStatus;
  rows: RequestSummary[];
  language: Language;
  disabled: boolean;
  onMove: (requestId: string, status: RequestStatusTarget, version: number) => void;
}) {
  const { t } = useTranslation();
  const { setNodeRef, isOver } = useDroppable({ id: status });

  return (
    <section
      ref={setNodeRef}
      data-testid={`column-${status}`}
      aria-labelledby={`column-${status}-heading`}
      className={`flex min-h-40 flex-col gap-2 rounded-lg border p-2 transition-colors ${
        isOver
          ? 'border-[var(--color-primary)] bg-[var(--color-primary-soft)]'
          : 'border-[var(--color-border)] bg-[var(--color-surface-raised)]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <h2
          id={`column-${status}-heading`}
          className="text-xs font-semibold text-[var(--color-ink)]"
        >
          {statusLabel(status, language)}
        </h2>
        <Badge
          tone="neutral"
          data-testid={`count-${status}`}
          aria-label={t('requests.board.count', { count: rows.length })}
        >
          {rows.length}
        </Badge>
      </div>

      {rows.length === 0 ? (
        <p className="px-1 py-4 text-xs text-[var(--color-ink-subtle)]">
          {t('requests.board.columnEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.id}>
              <BoardCard row={row} language={language} disabled={disabled} onMove={onMove} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One card. Draggable by its handle; movable by its status select. */
function BoardCard({
  row,
  language,
  disabled,
  onMove,
}: {
  row: RequestSummary;
  language: Language;
  disabled: boolean;
  onMove: (requestId: string, status: RequestStatusTarget, version: number) => void;
}) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: row.id });

  return (
    <article
      ref={setNodeRef}
      className={`rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-3 ${
        isDragging ? 'opacity-60' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <Link
          to={`/app/requests/${row.id}`}
          className="text-sm font-medium text-[var(--color-primary)] underline-offset-4 hover:underline"
        >
          {row.title}
        </Link>
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={t('requests.board.dragHandle', { code: row.code })}
          className="cursor-grab text-[var(--color-ink-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)]"
        >
          <GripVertical aria-hidden="true" className="size-4" />
        </button>
      </div>

      <p className="mt-1 font-mono text-[11px] text-[var(--color-ink-muted)]">{row.code}</p>

      {/* The same indicator the table shows: a card that is late must say so on the
          board too, or the two views disagree about which work is on fire. */}
      <div className="mt-1">
        <SlaBadge badge={row.sla ?? null} compact />
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <PriorityLabel priority={row.priority} language={language} />
        <span className="text-[11px] text-[var(--color-ink-subtle)]">
          {formatDate(row.createdAt, language)}
        </span>
      </div>

      <label className="mt-2 flex flex-col gap-1 text-[11px] text-[var(--color-ink-muted)]">
        <span className="sr-only">{t('requests.board.move', { code: row.code })}</span>
        <select
          value={row.status}
          disabled={disabled}
          aria-label={t('requests.board.move', { code: row.code })}
          onChange={(event) => {
            const next = MOVE_TARGETS.find((status) => status === event.target.value);
            if (next === undefined) return;
            onMove(row.id, next, row.version);
          }}
          className="h-8 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-2 text-xs"
        >
          {BOARD_COLUMNS.map((status) => (
            <option key={status} value={status}>
              {statusLabel(status, language)}
            </option>
          ))}
        </select>
      </label>
    </article>
  );
}

/**
 * A failed move, in the person's language.
 *
 * The two codes a board can provoke get their own sentence, because "something went
 * wrong" after a refused drag tells nobody what to do next.
 */
function moveErrorMessageKey(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 'ILLEGAL_TRANSITION') return 'requests.board.errorIllegal';
    if (error.code === 'STALE_VERSION') return 'requests.board.errorStale';
  }
  return errorMessageKey(error);
}
