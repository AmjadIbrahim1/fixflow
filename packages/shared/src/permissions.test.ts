import { describe, expect, it } from 'vitest';

import { SYSTEM_ROLES, can, evaluatePermissions, type RoleGrants } from './permissions.js';

/**
 * The evaluator is the single place where "what may this person do" is decided,
 * so these tests are the contract the API, the UI, and the audit trail all read
 * from. They are pure and cheap, which is why every rule gets its own case
 * instead of a table-driven smoke test.
 */
describe('evaluatePermissions', () => {
  it('denies when one role allows and another denies the same permission', () => {
    const roles: RoleGrants[] = [
      { roleKey: 'manager', grants: [{ permission: 'request.close', effect: 'allow' }] },
      { roleKey: 'technician', grants: [{ permission: 'request.close', effect: 'deny' }] },
    ];

    expect(evaluatePermissions(roles).has('request.close')).toBe(false);
  });

  it('allows when one role allows and the others say nothing about it', () => {
    const roles: RoleGrants[] = [
      { roleKey: 'manager', grants: [{ permission: 'request.assign', effect: 'allow' }] },
      { roleKey: 'employee', grants: [{ permission: 'request.create', effect: 'allow' }] },
    ];

    const effective = evaluatePermissions(roles);

    expect(can(effective, 'request.assign')).toBe(true);
    expect(can(effective, 'request.create')).toBe(true);
  });

  it('grants nothing at all from a disabled role, including its denials', () => {
    const roles: RoleGrants[] = [
      {
        roleKey: 'manager',
        disabled: true,
        grants: [{ permission: 'request.assign', effect: 'allow' }],
      },
      { roleKey: 'employee', grants: [{ permission: 'request.create', effect: 'allow' }] },
      {
        roleKey: 'auditor',
        disabled: true,
        grants: [{ permission: 'request.create', effect: 'deny' }],
      },
    ];

    const effective = evaluatePermissions(roles);

    expect(can(effective, 'request.assign')).toBe(false);
    // The disabled auditor's deny must not leak through to subtract a grant the
    // employee role legitimately carries.
    expect(can(effective, 'request.create')).toBe(true);
  });

  it('returns an empty set for a member with no roles', () => {
    expect(evaluatePermissions([]).size).toBe(0);
  });
});

describe('SYSTEM_ROLES', () => {
  it('ships exactly the six roles the product documents', () => {
    expect(SYSTEM_ROLES.map((role) => role.key)).toEqual([
      'org_admin',
      'manager',
      'technician',
      'employee',
      'resident',
      'vendor',
    ]);
  });

  it('gives the tenant administrator everything and the requesters the core workflow', () => {
    const permissionsOf = (key: string) =>
      evaluatePermissions(
        SYSTEM_ROLES.filter((role) => role.key === key).map((role) => ({
          roleKey: role.key,
          grants: role.grants,
        })),
      );

    // The administrator holds the whole catalogue — twenty-one capabilities since
    // P10-T5 added `preventive.manage`.
    expect(permissionsOf('org_admin').size).toBe(21);

    // A resident can report an issue, follow their own, and withdraw it — the
    // minimum for the product to work without visiting the role editor first.
    for (const requesterRole of ['resident', 'employee']) {
      expect([...permissionsOf(requesterRole)].sort()).toEqual([
        'request.cancel',
        'request.create',
        'request.view_own',
      ]);
    }

    // The operating roles ship the capabilities of the workflow they own. A
    // manager dispatches, a technician executes; either can start from a fresh
    // tenant without an admin editing the role editor first (P6-T3).
    expect([...permissionsOf('manager')].sort()).toEqual([
      'invoice.manage',
      'preventive.manage',
      'quote.approve',
      'report.view',
      'request.assign',
      'request.close',
      'request.view_all',
      'vendor.manage',
      'workorder.log',
      'workorder.update_status',
    ]);
    expect([...permissionsOf('technician')].sort()).toEqual([
      'request.view_own',
      'workorder.log',
      'workorder.update_status',
    ]);

    // The vendor role still ships empty: vendor work orders and quotes arrive in
    // P10, and guessing what an outside contractor may see is exactly the mistake
    // the internal-note rule exists to prevent.
    expect(permissionsOf('vendor').size).toBe(0);
  });
});
