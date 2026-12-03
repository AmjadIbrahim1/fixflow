/**
 * The vendor quote lifecycle (P10-T4, edgeCases Q89).
 *
 * Four states and three edges. The flow is deliberately tiny: a vendor drafts a
 * price, submits it, and somebody with `quote.approve` settles it. Everything
 * else — re-quoting after a rejection, withdrawing a draft — is a *new* row,
 * because the history of what was offered is the record a dispute needs.
 *
 * The table lives here rather than only in the database CHECK because the API
 * has to answer "may this move?" before it writes, and a refusal that names the
 * current state is a better answer than a constraint violation.
 */
export const QUOTE_STATUSES = ['draft', 'submitted', 'approved', 'rejected'] as const;

export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

/**
 * Where a quote may go next.
 *
 * `approved` and `rejected` are terminal: a decided price is history. Deciding
 * an already-decided quote would let two managers disagree in sequence and leave
 * the money column telling whichever story was written last.
 */
export const QUOTE_TRANSITIONS: Record<QuoteStatus, readonly QuoteStatus[]> = {
  draft: ['submitted'],
  submitted: ['approved', 'rejected'],
  approved: [],
  rejected: [],
};

/** Whether this edge exists. */
export function canTransitionQuote(from: QuoteStatus, to: QuoteStatus): boolean {
  return QUOTE_TRANSITIONS[from].includes(to);
}

/**
 * Whether the quote has been settled — approved or rejected.
 *
 * Used by the vendor projection to decide whether the firm may still revise: an
 * open quote can be replaced, a settled one cannot be touched.
 */
export function isSettledQuote(status: QuoteStatus): boolean {
  return status === 'approved' || status === 'rejected';
}

/** A quote whose price is now part of the work order's cost. */
export function isApprovedQuote(status: QuoteStatus): boolean {
  return status === 'approved';
}
