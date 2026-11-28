import { describe, expect, it } from 'vitest';

import { type AppError } from './errors.js';
import {
  REQUEST_STATUSES,
  assertTransition,
  canTransition,
  isTerminalStatus,
  nextStatuses,
} from './request-status.js';

/**
 * The request lifecycle (P5-T2).
 *
 * These tests are the specification of the workflow, written as a table rather
 * than as prose: which moves exist, who may make them, and which ones need a
 * reason. The service layer calls `assertTransition` before every write, so a bug
 * here is a bug in every status-changing route — which is exactly why it is a
 * pure function with its own suite instead of an `if` inside a handler.
 */
describe('request status machine', () => {
  it('lists every status the product uses', () => {
    expect([...REQUEST_STATUSES]).toEqual([
      'pending',
      'assigned',
      'in_progress',
      'waiting_parts',
      'resolved',
      'closed',
      'rejected',
      'cancelled',
    ]);
  });

  it.each([
    ['pending', 'assigned'],
    ['pending', 'in_progress'],
    ['pending', 'rejected'],
    ['pending', 'cancelled'],
    ['assigned', 'in_progress'],
    ['assigned', 'pending'],
    ['in_progress', 'waiting_parts'],
    ['in_progress', 'resolved'],
    ['waiting_parts', 'in_progress'],
    ['waiting_parts', 'resolved'],
    ['resolved', 'closed'],
  ] as const)('allows %s → %s for a manager', (from, to) => {
    expect(canTransition(from, to, 'manager')).toBe(true);
    expect(() => assertTransition(from, to, 'manager')).not.toThrow();
  });

  it.each([
    ['pending', 'resolved'],
    ['pending', 'closed'],
    ['assigned', 'resolved'],
    ['in_progress', 'closed'],
    ['resolved', 'pending'],
    ['closed', 'resolved'],
    ['rejected', 'in_progress'],
    ['cancelled', 'assigned'],
  ] as const)('refuses %s → %s', (from, to) => {
    expect(canTransition(from, to, 'manager')).toBe(false);
    expect(() => assertTransition(from, to, 'manager')).toThrowError(
      expect.objectContaining({ code: 'ILLEGAL_TRANSITION', status: 409 }),
    );
  });

  it('lets a technician work but not adjudicate', () => {
    expect(canTransition('assigned', 'in_progress', 'technician')).toBe(true);
    expect(canTransition('in_progress', 'waiting_parts', 'technician')).toBe(true);
    expect(canTransition('in_progress', 'resolved', 'technician')).toBe(true);

    // Rejection, cancellation, and closing are management decisions.
    expect(canTransition('pending', 'rejected', 'technician')).toBe(false);
    expect(canTransition('pending', 'cancelled', 'technician')).toBe(false);
    expect(canTransition('resolved', 'closed', 'technician')).toBe(false);
  });

  it('lets a requester cancel their own request, and nothing else', () => {
    expect(canTransition('pending', 'cancelled', 'requester')).toBe(true);
    expect(canTransition('assigned', 'cancelled', 'requester')).toBe(true);
    expect(canTransition('pending', 'assigned', 'requester')).toBe(false);
    expect(canTransition('in_progress', 'resolved', 'requester')).toBe(false);
  });

  it('allows Resolved → In Progress for a manager only, and only with a reason', () => {
    expect(canTransition('resolved', 'in_progress', 'manager')).toBe(true);
    expect(canTransition('resolved', 'in_progress', 'technician')).toBe(false);
    expect(canTransition('resolved', 'in_progress', 'requester')).toBe(false);

    const error = (() => {
      try {
        assertTransition('resolved', 'in_progress', 'manager');
        return null;
      } catch (caught) {
        return caught as AppError;
      }
    })();

    expect(error?.code).toBe('ILLEGAL_TRANSITION');
    expect(error?.details?.[0]?.path).toBe('reason');

    expect(() =>
      assertTransition('resolved', 'in_progress', 'manager', { reason: 'The leak came back' }),
    ).not.toThrow();
  });

  it('reopens a closed request only with a reason, and only as a manager or the requester', () => {
    expect(canTransition('closed', 'in_progress', 'manager')).toBe(true);
    expect(canTransition('closed', 'in_progress', 'requester')).toBe(true);
    expect(canTransition('closed', 'in_progress', 'technician')).toBe(false);

    expect(() => assertTransition('closed', 'in_progress', 'manager')).toThrowError(
      expect.objectContaining({ code: 'ILLEGAL_TRANSITION' }),
    );
    expect(() =>
      assertTransition('closed', 'in_progress', 'requester', { reason: 'Still broken' }),
    ).not.toThrow();
  });

  it('treats rejected and cancelled as terminal, and closed as reopenable', () => {
    expect(isTerminalStatus('rejected')).toBe(true);
    expect(isTerminalStatus('cancelled')).toBe(true);
    // Closed is *settled*, not terminal: it can be reopened inside the window
    // (edgeCases Q43), which the service enforces with `closed_at`.
    expect(isTerminalStatus('closed')).toBe(false);
    expect(isTerminalStatus('in_progress')).toBe(false);
  });

  it('offers only the moves the actor may actually make', () => {
    expect(nextStatuses('pending', 'manager')).toEqual([
      'assigned',
      'in_progress',
      'rejected',
      'cancelled',
    ]);
    expect(nextStatuses('pending', 'requester')).toEqual(['cancelled']);
    // A technician can finish work but cannot adjudicate it: closing a resolved
    // request belongs to the requester or a manager (Q23).
    expect(nextStatuses('resolved', 'technician')).toEqual([]);
    expect(nextStatuses('resolved', 'manager')).toEqual(['closed', 'in_progress']);
    expect(nextStatuses('rejected', 'manager')).toEqual([]);
  });
});
