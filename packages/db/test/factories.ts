import {
  memberRoles,
  organizationMembers,
  organizations,
  rolePermissions,
  roles,
  users,
  type MemberRole,
  type Organization,
  type OrganizationMember,
  type Role,
  type RolePermission,
  type User,
} from '../src/schema/index.js';

import type { Database } from '../src/tenant.js';

/**
 * Row factories for integration tests.
 *
 * Each factory fills every non-nullable column with a value that is valid but
 * obviously synthetic, so a failing assertion reads as "the *named* thing
 * broke" rather than "one of eleven columns was wrong". Callers override only
 * the column under test.
 *
 * The counter makes default values unique within a process: a test that inserts
 * two rows without specifying an email or slug gets two distinct ones, instead
 * of tripping over a unique index by accident.
 */
let sequence = 0;

function nextSequence(): number {
  sequence += 1;
  return sequence;
}

export async function createUser(db: Database, overrides: Partial<User> = {}): Promise<User> {
  const n = nextSequence();
  const [row] = await db
    .insert(users)
    .values({
      email: `user-${n}@example.test`,
      passwordHash: 'argon2id$placeholder',
      name: `Test User ${n}`,
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('createUser: insert returned no row');
  return row;
}

export async function createOrganization(
  db: Database,
  overrides: Partial<Organization> = {},
): Promise<Organization> {
  const n = nextSequence();
  const [row] = await db
    .insert(organizations)
    .values({
      name: `Test Org ${n}`,
      slug: `test-org-${n}`,
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('createOrganization: insert returned no row');
  return row;
}

export async function createMembership(
  db: Database,
  values: Pick<OrganizationMember, 'tenantId' | 'userId'> & Partial<OrganizationMember>,
): Promise<OrganizationMember> {
  const [row] = await db.insert(organizationMembers).values(values).returning();
  if (!row) throw new Error('createMembership: insert returned no row');
  return row;
}

export async function createRole(
  db: Database,
  values: Pick<Role, 'tenantId'> & Partial<Role>,
): Promise<Role> {
  const n = nextSequence();
  const [row] = await db
    .insert(roles)
    .values({ name: `Role ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createRole: insert returned no row');
  return row;
}

export async function grantPermission(
  db: Database,
  values: Pick<RolePermission, 'tenantId' | 'roleId' | 'permissionKey'> & Partial<RolePermission>,
): Promise<RolePermission> {
  const [row] = await db.insert(rolePermissions).values(values).returning();
  if (!row) throw new Error('grantPermission: insert returned no row');
  return row;
}

export async function assignRole(
  db: Database,
  values: Pick<MemberRole, 'tenantId' | 'memberId' | 'roleId'> & Partial<MemberRole>,
): Promise<MemberRole> {
  const [row] = await db.insert(memberRoles).values(values).returning();
  if (!row) throw new Error('assignRole: insert returned no row');
  return row;
}

/**
 * Asserts that a database operation fails with a specific PostgreSQL error code
 * (`23505` unique violation, `23503` FK violation, `23514` check violation,
 * `42501` insufficient privilege).
 *
 * Drizzle may wrap driver errors, so the whole `cause` chain is searched rather
 * than assuming one shape.
 */
export async function expectPgError(operation: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  let succeeded = false;
  try {
    await operation;
    succeeded = true;
  } catch (error) {
    caught = error;
  }

  if (succeeded) {
    throw new Error(
      `expected the operation to fail with PostgreSQL code ${code}, but it succeeded`,
    );
  }

  const codes: string[] = [];
  for (let current = caught as { code?: unknown; cause?: unknown } | undefined; current;) {
    if (typeof current.code === 'string') codes.push(current.code);
    current = current.cause as typeof current;
  }

  if (!codes.includes(code)) {
    throw new Error(
      `expected PostgreSQL error code ${code}, got [${codes.join(', ') || 'none'}] from: ${String(caught)}`,
    );
  }
}
