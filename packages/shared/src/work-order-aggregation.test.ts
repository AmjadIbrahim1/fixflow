import { describe, expect, it } from 'vitest';

import {
  aggregateRequestStatus,
  type WorkOrderStatus,
  type WorkOrderStatusRow,
} from './work-order-aggregation.js';

/**
 * The request status derived from its work orders (P6-T2).
 *
 * The request lifecycle and the work-order lifecycle are different things, and this
 * table is where they meet: a request's status is *derived* while it has live work
 * orders, so nobody has to keep two rows in step by hand. The truth table below is
 * the specification; the service calls this and writes nothing when it returns
 * `null`.
 */
const row = (status: WorkOrderStatus): WorkOrderStatusRow => ({ status });

describe('work-order aggregation', () => {
  it('changes nothing when there are no work orders', () => {
    // A request awaiting triage keeps `pending`; a request with no work orders is
    // not "assigned to nobody", it is simply not decomposed yet.
    expect(aggregateRequestStatus([])).toBeNull();
  });

  it('reports assigned while every work order is untouched', () => {
    expect(aggregateRequestStatus([row('assigned')])).toBe('assigned');
    expect(aggregateRequestStatus([row('assigned'), row('assigned')])).toBe('assigned');
  });

  it('reports in progress as soon as any order has started', () => {
    expect(aggregateRequestStatus([row('in_progress')])).toBe('in_progress');
    expect(aggregateRequestStatus([row('assigned'), row('in_progress')])).toBe('in_progress');
    expect(aggregateRequestStatus([row('completed'), row('in_progress')])).toBe('in_progress');
  });

  it('lets waiting for parts win over in progress', () => {
    // The request is blocked, and "blocked" is the more actionable fact even while
    // another work order is still moving.
    expect(aggregateRequestStatus([row('waiting_parts')])).toBe('waiting_parts');
    expect(aggregateRequestStatus([row('waiting_parts'), row('in_progress')])).toBe(
      'waiting_parts',
    );
    expect(aggregateRequestStatus([row('in_progress'), row('waiting_parts')])).toBe(
      'waiting_parts',
    );
  });

  it('reports resolved only when every order is completed', () => {
    expect(aggregateRequestStatus([row('completed')])).toBe('resolved');
    expect(aggregateRequestStatus([row('completed'), row('completed')])).toBe('resolved');
    expect(aggregateRequestStatus([row('completed'), row('waiting_parts')])).toBe('waiting_parts');
  });

  it('ignores cancelled work orders, and treats all-cancelled as no work orders', () => {
    expect(aggregateRequestStatus([row('completed'), row('cancelled')])).toBe('resolved');
    expect(aggregateRequestStatus([row('cancelled')])).toBeNull();
    expect(aggregateRequestStatus([row('cancelled'), row('cancelled')])).toBeNull();
  });

  it('walks the whole truth table without a surprise', () => {
    const cases: Array<[WorkOrderStatus[], ReturnType<typeof aggregateRequestStatus>]> = [
      [['assigned'], 'assigned'],
      [['in_progress'], 'in_progress'],
      [['waiting_parts'], 'waiting_parts'],
      [['completed'], 'resolved'],
      [['cancelled'], null],
      [['assigned', 'in_progress'], 'in_progress'],
      [['assigned', 'waiting_parts'], 'waiting_parts'],
      [['assigned', 'completed'], 'assigned'],
      [['in_progress', 'completed'], 'in_progress'],
      [['waiting_parts', 'completed'], 'waiting_parts'],
      [['in_progress', 'waiting_parts'], 'waiting_parts'],
      [['assigned', 'in_progress', 'waiting_parts'], 'waiting_parts'],
      [['assigned', 'in_progress', 'completed'], 'in_progress'],
      [['assigned', 'waiting_parts', 'completed'], 'waiting_parts'],
      [['in_progress', 'waiting_parts', 'completed'], 'waiting_parts'],
    ];

    for (const [statuses, expected] of cases) {
      expect(aggregateRequestStatus(statuses.map(row)), statuses.join('+')).toBe(expected);
    }
  });

  it('is order-independent', () => {
    const forward = aggregateRequestStatus([
      row('assigned'),
      row('waiting_parts'),
      row('completed'),
    ]);
    const reverse = aggregateRequestStatus([
      row('completed'),
      row('waiting_parts'),
      row('assigned'),
    ]);
    expect(forward).toBe(reverse);
  });
});
