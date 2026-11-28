import type { PermissionKey } from '@fixflow/shared';

/**
 * Who should get this job (P6-T4).
 *
 * Kept pure and separated from the query so the ranking is testable without a
 * database. The rules, in order:
 *
 *  1. **Eligibility, not preference.** The person must be available (leave is a
 *     hard exclusion), hold `workorder.update_status` (a role without it cannot
 *     do the job), and be under the tenant's open-order cap.
 *  2. **Least loaded wins.** Workload is the only signal the product can measure
 *     honestly today; skill matching needs a skills model that does not exist
 *     yet, and inventing one in the sort would be a lie told in code.
 *  3. **Same-property affinity breaks a workload tie.** Sending the person who is
 *     already in the building saves a trip, and it is a fact the dispatch board
 *     already has.
 *  4. **Member id is the final tie-break**, so the same input always produces the
 *     same answer — a button that picks a different person on every press is not
 *     a tool.
 *
 * `null` is a valid answer and means "leave it unassigned": the order stays in
 * the unassigned queue and the dispatcher is notified (the notification itself is
 * P8's worker; this phase records the event).
 */
export interface AutoAssignCandidate {
  memberId: string;
  availability: 'available' | 'unavailable';
  permissions: ReadonlySet<PermissionKey>;
  /** Live open work orders already held (the order being assigned is excluded). */
  openOrders: number;
  /** Of those open orders, how many sit on the same property. */
  samePropertyOrders: number;
}

/**
 * The member id to assign, or `null` when nobody is eligible.
 *
 * `cap` is the tenant's `maxOpenWorkOrdersPerTechnician`; an eligibility check
 * rather than an error, because auto-assignment must never throw when the pool is
 * empty — it reports that nobody was found and leaves the order for a person.
 */
export function pickAutoAssignee(
  candidates: readonly AutoAssignCandidate[],
  cap: number,
): string | null {
  if (!Number.isInteger(cap) || cap < 1) {
    throw new Error('pickAutoAssignee: cap must be a positive integer');
  }

  const eligible = candidates.filter(
    (candidate) =>
      candidate.availability === 'available' &&
      candidate.permissions.has('workorder.update_status') &&
      candidate.openOrders < cap,
  );

  if (eligible.length === 0) return null;

  eligible.sort((left, right) => {
    if (left.openOrders !== right.openOrders) return left.openOrders - right.openOrders;
    if (left.samePropertyOrders !== right.samePropertyOrders) {
      return right.samePropertyOrders - left.samePropertyOrders;
    }
    return left.memberId < right.memberId ? -1 : left.memberId > right.memberId ? 1 : 0;
  });

  return eligible[0]?.memberId ?? null;
}
