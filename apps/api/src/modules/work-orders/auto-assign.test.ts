import { describe, expect, it } from 'vitest';

import { pickAutoAssignee, type AutoAssignCandidate } from './auto-assign.js';

import type { PermissionKey } from '@fixflow/shared';

/**
 * Auto-assignment is a pure decision (P6-T4).
 *
 * The interesting part is not the query — it is the ranking, and the fact that
 * the same input must produce the same answer every time. A dispatcher who runs
 * "auto-assign" twice and gets two different people has lost trust in the button.
 */
function candidate(
  memberId: string,
  overrides: Partial<AutoAssignCandidate> = {},
): AutoAssignCandidate {
  return {
    memberId,
    availability: 'available',
    permissions: new Set<PermissionKey>(['workorder.update_status', 'workorder.log']),
    openOrders: 0,
    samePropertyOrders: 0,
    ...overrides,
  };
}

describe('pickAutoAssignee', () => {
  it('picks the least-loaded eligible technician', () => {
    const picked = pickAutoAssignee(
      [
        candidate('member-a', { openOrders: 3 }),
        candidate('member-b', { openOrders: 1 }),
        candidate('member-c', { openOrders: 2 }),
      ],
      10,
    );

    expect(picked).toBe('member-b');
  });

  it('excludes unavailable technicians and anyone at or over the cap', () => {
    const picked = pickAutoAssignee(
      [
        candidate('member-a', { availability: 'unavailable', openOrders: 0 }),
        candidate('member-b', { openOrders: 3 }),
        candidate('member-c', { openOrders: 2 }),
      ],
      3,
    );

    expect(picked).toBe('member-c');
  });

  it('prefers same-property affinity when workloads tie, then the lowest id', () => {
    const tied = pickAutoAssignee(
      [
        candidate('member-c', { openOrders: 1, samePropertyOrders: 0 }),
        candidate('member-a', { openOrders: 1, samePropertyOrders: 2 }),
        candidate('member-b', { openOrders: 1, samePropertyOrders: 2 }),
      ],
      10,
    );
    expect(tied).toBe('member-a');

    const noAffinity = pickAutoAssignee(
      [
        candidate('member-c', { openOrders: 1 }),
        candidate('member-a', { openOrders: 1 }),
        candidate('member-b', { openOrders: 1 }),
      ],
      10,
    );
    expect(noAffinity).toBe('member-a');
  });

  it('is deterministic across shuffled input and returns null when nobody is eligible', () => {
    const base = [
      candidate('member-a', { openOrders: 2, samePropertyOrders: 1 }),
      candidate('member-b', { openOrders: 1, samePropertyOrders: 0 }),
      candidate('member-c', { openOrders: 1, samePropertyOrders: 1 }),
      candidate('member-d', { openOrders: 1, samePropertyOrders: 1 }),
    ];

    const answers = new Set<string | null>();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const shuffled = [...base].sort(() => Math.random() - 0.5);
      answers.add(pickAutoAssignee(shuffled, 10));
    }
    expect([...answers]).toEqual(['member-c']);

    expect(pickAutoAssignee([], 10)).toBeNull();
    expect(
      pickAutoAssignee([candidate('member-a', { permissions: new Set(['workorder.log']) })], 10),
    ).toBeNull();
    expect(
      pickAutoAssignee(
        [
          candidate('member-a', { availability: 'unavailable' }),
          candidate('member-b', { openOrders: 5 }),
        ],
        5,
      ),
    ).toBeNull();
  });
});
