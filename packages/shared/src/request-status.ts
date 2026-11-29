import { AppError } from './errors.js';

/**
 * The request lifecycle, as one table.
 *
 * The floor plan draws the happy path (`Submitted → Pending → Assigned →
 * In Progress → Resolved → Closed`) and notes that a request may also wait for
 * parts, be rejected, or be cancelled. This module turns that drawing into the
 * only thing code can be checked against: an explicit set of edges, who may take
 * each one, and which ones need a reason.
 *
 * Why a pure function and not guards sprinkled through the service:
 *
 *  - **Every status change goes through one door.** A route that forgets a rule
 *    is a route that cannot exist, because `assertTransition` is what the service
 *    calls before writing.
 *  - **The rules are testable without a database.** The truth table below is the
 *    specification; the suite asserts every edge and a representative set of
 *    non-edges, including the same edge for three different actors.
 *  - **The interface can ask.** `nextStatuses(status, actor)` is what a status
 *    menu needs, and it comes from the same table the server enforces — so a
 *    button the UI offers is a move the API accepts.
 *
 * Deliberate decisions worth knowing:
 *
 *  - **`closed` is not terminal.** It is settled, and it can be reopened inside a
 *    window (edgeCases Q43); the *window* is a time question the service answers
 *    with `closed_at`, not something a status table can know.
 *  - **`rejected` and `cancelled` are terminal.** A request refused by the
 *    organization, or withdrawn by its requester, is finished; new work is a new
 *    request, which keeps the history honest.
 *  - **Resolved → In Progress is a manager reopening work**, and it needs a reason
 *    in the record, not in a log somebody has to correlate later.
 *  - **A technician cannot close.** Closing is the requester accepting the fix or
 *    a manager settling it (Q23); a technician confirming their own work is the
 *    one adjudication this workflow refuses to allow.
 */

/** Every status a request can be in, in lifecycle order. */
export const REQUEST_STATUSES = [
  'pending',
  'assigned',
  'in_progress',
  'waiting_parts',
  'resolved',
  'closed',
  'rejected',
  'cancelled',
] as const;

export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** Priorities, lowest first. The SLA is computed from the stored value (R4). */
export const REQUEST_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type RequestPriority = (typeof REQUEST_PRIORITIES)[number];

/**
 * Who is asking for the change.
 *
 * Deliberately coarse. Fine-grained permissions decide *whether* a person may act
 * (`workorder.update_status`, `request.close`, …); this table decides whether the
 * *move itself* exists for someone in that role. A technician with every
 * permission still cannot close a request, because closing is not a technician's
 * move.
 */
export type RequestActor = 'manager' | 'technician' | 'requester';

interface TransitionRule {
  actors: readonly RequestActor[];
  /** A move that changes the meaning of the work must carry a reason. */
  requiresReason?: boolean;
}

/**
 * Why a request was cancelled (Q24: a predefined list, not free text).
 *
 * A fixed vocabulary is what makes cancellations countable ("how often do we get
 * duplicates?"), and it stops the field becoming a second description nobody
 * reads. `other` exists so the list is not a lie for the cases the list missed —
 * the optional note carries the detail.
 */
export const CANCEL_REASONS = [
  'duplicate',
  'no_longer_needed',
  'resolved_informally',
  'wrong_unit',
  'other',
] as const;

export type CancelReason = (typeof CANCEL_REASONS)[number];

/** The edges. Declaration order is the order the interface offers them in. */
const TRANSITIONS: Record<RequestStatus, Partial<Record<RequestStatus, TransitionRule>>> = {
  pending: {
    assigned: { actors: ['manager'] },
    in_progress: { actors: ['manager'] },
    rejected: { actors: ['manager'] },
    cancelled: { actors: ['manager', 'requester'] },
  },
  assigned: {
    in_progress: { actors: ['manager', 'technician'] },
    // Un-assigning puts the request back in the triage queue.
    pending: { actors: ['manager'] },
    cancelled: { actors: ['manager', 'requester'] },
  },
  in_progress: {
    waiting_parts: { actors: ['manager', 'technician'] },
    resolved: { actors: ['manager', 'technician'] },
    cancelled: { actors: ['manager'] },
  },
  waiting_parts: {
    in_progress: { actors: ['manager', 'technician'] },
    resolved: { actors: ['manager', 'technician'] },
    cancelled: { actors: ['manager'] },
  },
  resolved: {
    closed: { actors: ['manager', 'requester'] },
    in_progress: { actors: ['manager'], requiresReason: true },
  },
  closed: {
    // Reopen. The 7-day window (edgeCases Q43) is a time rule, enforced by the
    // service against `closed_at`.
    in_progress: { actors: ['manager', 'requester'], requiresReason: true },
  },
  rejected: {},
  cancelled: {},
};

/** Statuses nothing can leave. */
export const TERMINAL_STATUSES: readonly RequestStatus[] = ['rejected', 'cancelled'];

const TERMINAL_STATUS_SET: ReadonlySet<RequestStatus> = new Set(TERMINAL_STATUSES);

/** `closed` is settled but reopenable; this answers only about finality. */
export function isTerminalStatus(status: RequestStatus): boolean {
  return TERMINAL_STATUS_SET.has(status);
}

/** Whether this move exists for this actor. */
export function canTransition(
  from: RequestStatus,
  to: RequestStatus,
  actor: RequestActor,
): boolean {
  const rule = TRANSITIONS[from][to];
  return rule !== undefined && rule.actors.includes(actor);
}

/**
 * Whether this move needs a reason.
 *
 * Exposed so a route can answer `400` with a field-level message *before* doing
 * any work, while `assertTransition` remains the single authority.
 */
export function transitionRequiresReason(from: RequestStatus, to: RequestStatus): boolean {
  return TRANSITIONS[from][to]?.requiresReason === true;
}

/** The moves this actor may take from `status`, in the order the UI offers them. */
export function nextStatuses(from: RequestStatus, actor: RequestActor): RequestStatus[] {
  return (Object.keys(TRANSITIONS[from]) as RequestStatus[]).filter((to) =>
    canTransition(from, to, actor),
  );
}

export interface TransitionOptions {
  /** Recorded on the request and in its timeline when the move needs one. */
  reason?: string;
}

/**
 * Throws unless the move is legal for this actor (and carries a reason when one
 * is required).
 *
 * `ILLEGAL_TRANSITION` (409) for both refusals — a move that does not exist and a
 * move this actor may not take are the same answer to the caller: this state
 * change is refused. A missing reason is also `409` with `details[0].path =
 * 'reason'`, because the caller asked for a transition and did not supply what it
 * requires; `400` would suggest the request was malformed rather than refused.
 */
export function assertTransition(
  from: RequestStatus,
  to: RequestStatus,
  actor: RequestActor,
  options: TransitionOptions = {},
): void {
  const rule = TRANSITIONS[from][to];

  if (rule === undefined) {
    throw new AppError('ILLEGAL_TRANSITION', 409, `لا يمكن الانتقال من «${from}» إلى «${to}».`, [
      { path: 'status', message: `transition ${from} → ${to} does not exist` },
    ]);
  }

  if (!rule.actors.includes(actor)) {
    throw new AppError('ILLEGAL_TRANSITION', 409, `هذا الانتقال غير مسموح لهذا المستخدم.`, [
      { path: 'status', message: `${actor} may not move ${from} → ${to}` },
    ]);
  }

  if (rule.requiresReason === true && (options.reason ?? '').trim() === '') {
    throw new AppError('ILLEGAL_TRANSITION', 409, 'هذا الانتقال يتطلب ذكر السبب.', [
      { path: 'reason', message: `transition ${from} → ${to} requires a reason` },
    ]);
  }
}
