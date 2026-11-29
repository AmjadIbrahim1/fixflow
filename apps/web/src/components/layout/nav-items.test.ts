import { describe, expect, it } from 'vitest';

import { NAV_ITEMS, navItemsFor } from './nav-items';

/**
 * The sidebar's visibility rule (P7-T5).
 *
 * Written because the SLA screens shipped reachable only by typing the URL: both
 * pages were built and tested, and no navigation entry pointed at them. A test that
 * asserts the *set* of destinations per role is the cheapest guard against the next
 * screen landing the same way.
 *
 * This is a UI affordance, not the authorisation boundary — the API answers `403` on
 * its own, and the tests there cover that. What is asserted here is that the browser
 * does not invite somebody to a refusal.
 */
describe('navItemsFor', () => {
  const paths = (roleKeys: readonly string[]) => navItemsFor(roleKeys).map((item) => item.to);

  it('gives a manager the service-level queue', () => {
    expect(paths(['manager'])).toContain('/app/sla');
  });

  it('gives an organization admin the service-level queue', () => {
    expect(paths(['org_admin'])).toContain('/app/sla');
  });

  it('hides the service-level queue from a resident', () => {
    // A resident has `request.view_own`, so the overdue queue is a 403 for them. A
    // link that only produces a refusal is worse than no link.
    expect(paths(['resident'])).not.toContain('/app/sla');
    expect(paths(['employee'])).not.toContain('/app/sla');
  });

  it('keeps the screens everybody needs', () => {
    // The gate must not swallow the product while hiding one destination.
    for (const role of ['resident', 'technician', 'manager']) {
      expect(paths([role])).toEqual(
        expect.arrayContaining(['/app/dashboard', '/app/requests', '/app/work-orders']),
      );
    }
  });

  it('shows a destination when any held role allows it', () => {
    // A person with two roles is not one role or the other: a technician who is also a
    // manager runs the queue, and a filter that took the first role would hide it.
    expect(paths(['technician', 'manager'])).toContain('/app/sla');
  });

  it('hides every gated destination from somebody with no roles', () => {
    // A pending member reaches the shell with no roles at all; the unguarded
    // destinations still render, which is what keeps the screen from being empty.
    expect(paths([])).toEqual([
      ...NAV_ITEMS.filter((item) => item.visibleTo === undefined).map((item) => item.to),
    ]);
    expect(paths([]).length).toBeGreaterThan(0);
  });
});
