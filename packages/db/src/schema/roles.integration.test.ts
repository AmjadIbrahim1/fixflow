import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  assignRole,
  createMembership,
  createOrganization,
  createRole,
  createUser,
  expectPgError,
  grantPermission,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';

import { memberRoles, permissions, rolePermissions, roles } from './index.js';

/**
 * Database guarantees behind RBAC (P3-T2).
 *
 * The evaluator in `@fixflow/shared` decides *what a grant set means*. These
 * tests cover the other half: that a grant set which contradicts the tenant
 * boundary cannot be stored in the first place, even if a future service has a
 * bug. Every assertion here is a constraint, not a code path.
 */
describe('role-based access control', () => {
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  describe('permission catalog', () => {
    it('is seeded by migration with every implemented capability', async () => {
      const rows = await tdb.db.select({ key: permissions.key }).from(permissions);

      // Twenty-one since P10-T5 added `preventive.manage`. The exact number is the
      // point: a capability added to the code without a catalogue row fails a
      // foreign key when a role grants it, and a row added without code is a
      // permission nobody can exercise.
      expect(rows).toHaveLength(21);
      expect(rows.map((row) => row.key)).toContain('quote.approve');
      expect(rows.map((row) => row.key)).toContain('organization.manage');
      expect(rows.map((row) => row.key)).toContain('preventive.manage');
    });

    it('rejects a key that is not `domain.action`', async () => {
      await expectPgError(
        tdb.db.insert(permissions).values({ key: 'Not A Permission', description: 'typo' }),
        '23514',
      );
    });
  });

  describe('roles', () => {
    it('allows the same role name in two different tenants', async () => {
      const first = await createOrganization(tdb.db);
      const second = await createOrganization(tdb.db);

      await createRole(tdb.db, { tenantId: first.id, name: 'فني' });
      await createRole(tdb.db, { tenantId: second.id, name: 'فني' });

      const rows = await tdb.db.select().from(roles).where(eq(roles.name, 'فني'));
      expect(rows).toHaveLength(2);
    });

    it('rejects a duplicate role name inside one tenant', async () => {
      const tenant = await createOrganization(tdb.db);

      await createRole(tdb.db, { tenantId: tenant.id, name: 'فني' });

      await expectPgError(createRole(tdb.db, { tenantId: tenant.id, name: 'فني' }), '23505');
    });

    it('rejects a system role that has no stable key', async () => {
      const tenant = await createOrganization(tdb.db);

      await expectPgError(
        createRole(tdb.db, { tenantId: tenant.id, name: 'Org Admin', isSystem: true }),
        '23514',
      );
    });

    it('rejects a tenant role that claims a system key', async () => {
      const tenant = await createOrganization(tdb.db);

      await expectPgError(
        createRole(tdb.db, { tenantId: tenant.id, name: 'Impostor', systemKey: 'org_admin' }),
        '23514',
      );
    });
  });

  describe('role permissions', () => {
    it('stores an allow and a deny row for the same permission across different roles', async () => {
      const tenant = await createOrganization(tdb.db);
      const manager = await createRole(tdb.db, { tenantId: tenant.id, name: 'مدير' });
      const auditor = await createRole(tdb.db, { tenantId: tenant.id, name: 'مراقب' });

      await grantPermission(tdb.db, {
        tenantId: tenant.id,
        roleId: manager.id,
        permissionKey: 'request.close',
        effect: 'allow',
      });
      await grantPermission(tdb.db, {
        tenantId: tenant.id,
        roleId: auditor.id,
        permissionKey: 'request.close',
        effect: 'deny',
      });

      const rows = await tdb.db
        .select()
        .from(rolePermissions)
        .where(eq(rolePermissions.permissionKey, 'request.close'));
      expect(rows.map((row) => row.effect).sort()).toEqual(['allow', 'deny']);
    });

    it('rejects a permission that is not in the catalog', async () => {
      const tenant = await createOrganization(tdb.db);
      const role = await createRole(tdb.db, { tenantId: tenant.id, name: 'مدير' });

      await expectPgError(
        grantPermission(tdb.db, {
          tenantId: tenant.id,
          roleId: role.id,
          permissionKey: 'request.teleport',
        }),
        '23503',
      );
    });

    it('rejects an effect other than allow or deny', async () => {
      const tenant = await createOrganization(tdb.db);
      const role = await createRole(tdb.db, { tenantId: tenant.id, name: 'مدير' });

      await expectPgError(
        grantPermission(tdb.db, {
          tenantId: tenant.id,
          roleId: role.id,
          permissionKey: 'request.assign',
          effect: 'maybe',
        }),
        '23514',
      );
    });

    it('rejects a grant whose tenant does not match the role tenant', async () => {
      // The service is expected to check this, but the composite foreign key
      // means a forgotten check fails closed instead of mixing tenants
      // (edgeCases E8).
      const tenantA = await createOrganization(tdb.db);
      const tenantB = await createOrganization(tdb.db);
      const roleOfB = await createRole(tdb.db, { tenantId: tenantB.id, name: 'مدير' });

      await expectPgError(
        grantPermission(tdb.db, {
          tenantId: tenantA.id,
          roleId: roleOfB.id,
          permissionKey: 'request.assign',
        }),
        '23503',
      );
    });

    it('removes grants when the role is deleted', async () => {
      const tenant = await createOrganization(tdb.db);
      const role = await createRole(tdb.db, { tenantId: tenant.id, name: 'مدير' });
      await grantPermission(tdb.db, {
        tenantId: tenant.id,
        roleId: role.id,
        permissionKey: 'request.assign',
      });

      await tdb.db.delete(roles).where(eq(roles.id, role.id));

      const rows = await tdb.db.select().from(rolePermissions);
      expect(rows).toHaveLength(0);
    });
  });

  describe('member roles', () => {
    it('lets one member hold several roles', async () => {
      const tenant = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);
      const member = await createMembership(tdb.db, { tenantId: tenant.id, userId: user.id });
      const first = await createRole(tdb.db, { tenantId: tenant.id, name: 'مدير' });
      const second = await createRole(tdb.db, { tenantId: tenant.id, name: 'فني' });

      await assignRole(tdb.db, { tenantId: tenant.id, memberId: member.id, roleId: first.id });
      await assignRole(tdb.db, { tenantId: tenant.id, memberId: member.id, roleId: second.id });

      const rows = await tdb.db
        .select()
        .from(memberRoles)
        .where(eq(memberRoles.memberId, member.id));
      expect(rows).toHaveLength(2);
    });

    it('rejects a membership from one tenant being given a role from another', async () => {
      const tenantA = await createOrganization(tdb.db);
      const tenantB = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);
      const memberOfA = await createMembership(tdb.db, { tenantId: tenantA.id, userId: user.id });
      const roleOfB = await createRole(tdb.db, { tenantId: tenantB.id, name: 'مدير' });

      await expectPgError(
        assignRole(tdb.db, {
          tenantId: tenantB.id,
          memberId: memberOfA.id,
          roleId: roleOfB.id,
        }),
        '23503',
      );
    });

    it('is removed when the membership is removed', async () => {
      const tenant = await createOrganization(tdb.db);
      const user = await createUser(tdb.db);
      const member = await createMembership(tdb.db, { tenantId: tenant.id, userId: user.id });
      const role = await createRole(tdb.db, { tenantId: tenant.id, name: 'فني' });
      await assignRole(tdb.db, { tenantId: tenant.id, memberId: member.id, roleId: role.id });

      await tdb.db.delete(memberRoles).where(eq(memberRoles.memberId, member.id));

      expect(await tdb.db.select().from(memberRoles)).toHaveLength(0);
    });
  });
});
