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

  it('gives the tenant administrator every permission and nobody else any', () => {
    const [orgAdmin, ...rest] = SYSTEM_ROLES;

    expect(evaluatePermissions([{ roleKey: orgAdmin!.key, grants: orgAdmin!.grants }]).size).toBe(
      19,
    );
    for (const role of rest) {
      expect(evaluatePermissions([{ roleKey: role.key, grants: role.grants }]).size).toBe(0);
    }
  });
});
