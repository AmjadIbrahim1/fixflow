import { describe, expect, it } from 'vitest';

import {
  QUOTE_STATUSES,
  QUOTE_TRANSITIONS,
  canTransitionQuote,
  isApprovedQuote,
  isSettledQuote,
} from './quote-status.js';

import type { QuoteStatus } from './quote-status.js';

/**
 * The quote lifecycle (P10-T4).
 *
 * Three things are worth pinning: a draft cannot be approved without being
 * submitted (the manager would be approving a price the vendor never offered),
 * a decided quote cannot be decided again, and every status is reachable from
 * exactly the edges the table declares — so adding a status without an edge is a
 * test failure rather than a quote that can never be created.
 */
describe('quote status', () => {
  it('offers exactly the documented edges', () => {
    expect(QUOTE_TRANSITIONS).toEqual({
      draft: ['submitted'],
      submitted: ['approved', 'rejected'],
      approved: [],
      rejected: [],
    });
  });

  it('allows a draft to be submitted but never straight to approved', () => {
    expect(canTransitionQuote('draft', 'submitted')).toBe(true);
    expect(canTransitionQuote('draft', 'approved')).toBe(false);
    expect(canTransitionQuote('draft', 'rejected')).toBe(false);
    expect(canTransitionQuote('draft', 'draft')).toBe(false);
  });

  it('lets a submitted quote be decided exactly once', () => {
    expect(canTransitionQuote('submitted', 'approved')).toBe(true);
    expect(canTransitionQuote('submitted', 'rejected')).toBe(true);
    expect(canTransitionQuote('approved', 'rejected')).toBe(false);
    expect(canTransitionQuote('rejected', 'approved')).toBe(false);
    expect(canTransitionQuote('approved', 'submitted')).toBe(false);
  });

  it('reaches every status declared in the catalogue', () => {
    const reached = new Set<QuoteStatus>(['draft']);
    for (const status of QUOTE_STATUSES) {
      for (const next of QUOTE_TRANSITIONS[status]) reached.add(next);
    }
    expect([...reached].sort()).toEqual([...QUOTE_STATUSES].sort());
  });

  it('treats approved and rejected as settled, and only approved as a cost', () => {
    expect(QUOTE_STATUSES.filter(isSettledQuote)).toEqual(['approved', 'rejected']);
    expect(QUOTE_STATUSES.filter(isApprovedQuote)).toEqual(['approved']);
    expect(isSettledQuote('submitted')).toBe(false);
  });
});
