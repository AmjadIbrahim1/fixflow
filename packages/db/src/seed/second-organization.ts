import { SYSTEM_ROLES } from '@fixflow/shared';
import { eq } from 'drizzle-orm';

import { nextRequestCode } from '../request-code.js';
import * as schema from '../schema/index.js';
import { withTenant } from '../tenant.js';

import type { Database } from '../tenant.js';

/**
 * The second demo organization (P13-T6).
 *
 * The plan asked for **two** organizations, and the reason is not decoration:
 * every claim this product makes about isolation ("tenant A cannot see tenant B")
 * is unverifiable in a demo that has one tenant. A reviewer who signs in as this
 * tenant's resident must see their own request, not the tower's five.
 *
 * It is deliberately smaller than the first tenant: one property, one unit, one
 * resident, two categories, one request. The full lifecycle is exercised in
 * `nile-facilities`; what this one needs to prove is that a second workspace
 * exists, is reachable, and is separate.
 */

/** Fixed id, for the same reason the first tenant's is fixed: re-runnability. */
export const SECOND_TENANT_ID = '018f0000-0000-7000-8000-000000000002';

const SECOND_SLUG = 'maadi-gardens';

/** Named consts: `ACCOUNTS[0]` is `possibly undefined` under `noUncheckedIndexedAccess`. */
const ADMIN_ACCOUNT = {
  key: 'admin' as const,
  id: '018f0000-0000-7000-8000-000000000201',
  email: 'admin@garden.demo',
  name: 'هالة سمير',
  role: 'org_admin' as const,
  locale: 'ar' as const,
  note: 'مديرة المنظمة الثانية: تُثبت أن العزل بين المستأجرين حقيقي',
} as const;

const RESIDENT_ACCOUNT = {
  key: 'resident' as const,
  id: '018f0000-0000-7000-8000-000000000202',
  email: 'resident@garden.demo',
  name: 'طارق منير',
  role: 'resident' as const,
  locale: 'en' as const,
  note: 'مقيم في G-201: يرى طلبه فقط، لا يرى أي طلب من برج النيل',
} as const;

const ACCOUNTS = [ADMIN_ACCOUNT, RESIDENT_ACCOUNT] as const;

const MEMBER_IDS = {
  admin: '018f0000-0000-7000-8002-000000000201',
  resident: '018f0000-0000-7000-8002-000000000202',
} as const;

const PROPERTY_ID = '018f0000-0000-7003-8000-000000000001';
const BUILDING_ID = '018f0000-0000-7003-8000-000000000002';
const UNIT_ID = '018f0000-0000-7003-8000-000000000101';
const POLICY_ID = '018f0000-0000-7003-8000-000000000301';
const CATEGORY_PLUMBING = '018f0000-0000-7003-8000-000000000401';
const CATEGORY_ELECTRICAL = '018f0000-0000-7003-8000-000000000402';
const REQUEST_ID = '018f0000-0000-7003-8000-000000000501';

export interface SecondOrganizationSummary {
  created: boolean;
  tenantId: string;
  organizationSlug: string;
  accounts: number;
  requests: number;
}

async function exists(db: Database): Promise<boolean> {
  return withTenant(db, SECOND_TENANT_ID, async (tx) => {
    const rows = await tx
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, SECOND_TENANT_ID))
      .limit(1);
    return rows.length > 0;
  });
}

/** Counts that must be identical after a second run. */
export async function secondOrganizationSummary(db: Database): Promise<SecondOrganizationSummary> {
  return withTenant(db, SECOND_TENANT_ID, async (tx) => {
    const organizations = await tx
      .select({ slug: schema.organizations.slug })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, SECOND_TENANT_ID));
    const accounts = await tx
      .select({ id: schema.organizationMembers.id })
      .from(schema.organizationMembers)
      .where(eq(schema.organizationMembers.tenantId, SECOND_TENANT_ID));
    const requests = await tx
      .select({ id: schema.maintenanceRequests.id })
      .from(schema.maintenanceRequests)
      .where(eq(schema.maintenanceRequests.tenantId, SECOND_TENANT_ID));

    return {
      created: false,
      tenantId: SECOND_TENANT_ID,
      organizationSlug: organizations[0]?.slug ?? SECOND_SLUG,
      accounts: accounts.length,
      requests: requests.length,
    };
  });
}

/**
 * Creates the second organization.
 *
 * `passwordHash` is required rather than hashed here: `seedDemo` already hashes
 * the one documented demo password, and hashing is the expensive part of seeding.
 * It also keeps this file from importing `index.ts` — a circular import between
 * two seed modules is the kind of thing that works until it does not.
 */
export async function seedSecondOrganization(
  db: Database,
  passwordHash: string,
): Promise<SecondOrganizationSummary> {
  if (await exists(db)) {
    return { ...(await secondOrganizationSummary(db)), created: false };
  }

  const joinedAt = new Date('2026-11-20T08:00:00.000Z');

  await db
    .insert(schema.users)
    .values(
      ACCOUNTS.map((account) => ({
        id: account.id,
        email: account.email,
        passwordHash,
        name: account.name,
        locale: account.locale,
        emailVerifiedAt: joinedAt,
      })),
    )
    .onConflictDoNothing();

  await withTenant(db, SECOND_TENANT_ID, async (tx) => {
    await tx.insert(schema.organizations).values({
      id: SECOND_TENANT_ID,
      name: 'حدائق المعادي',
      slug: SECOND_SLUG,
      timezone: 'Africa/Cairo',
      settings: { demo: true },
    });

    await tx.insert(schema.organizationDirectory).values({
      organizationId: SECOND_TENANT_ID,
      name: 'حدائق المعادي',
      slug: SECOND_SLUG,
    });

    const roles = await tx
      .insert(schema.roles)
      .values(
        SYSTEM_ROLES.map((definition) => ({
          tenantId: SECOND_TENANT_ID,
          name: definition.name,
          description: definition.description,
          isSystem: true,
          systemKey: definition.key,
        })),
      )
      .returning({ id: schema.roles.id, systemKey: schema.roles.systemKey });

    await tx.insert(schema.rolePermissions).values(
      roles.flatMap((role) => {
        const definition = SYSTEM_ROLES.find((candidate) => candidate.key === role.systemKey);
        return (definition?.grants ?? []).map((grant) => ({
          tenantId: SECOND_TENANT_ID,
          roleId: role.id,
          permissionKey: grant.permission,
          effect: grant.effect,
        }));
      }),
    );

    const roleByKey = new Map(roles.map((role) => [role.systemKey ?? '', role.id]));

    await tx.insert(schema.organizationMembers).values([
      {
        id: MEMBER_IDS.admin,
        tenantId: SECOND_TENANT_ID,
        userId: ADMIN_ACCOUNT.id,
        status: 'active',
        joinedAt,
      },
      {
        id: MEMBER_IDS.resident,
        tenantId: SECOND_TENANT_ID,
        userId: RESIDENT_ACCOUNT.id,
        status: 'active',
        joinedAt,
      },
    ]);

    await tx.insert(schema.memberRoles).values(
      [
        { memberId: MEMBER_IDS.admin, role: 'org_admin' },
        { memberId: MEMBER_IDS.resident, role: 'resident' },
      ].map(({ memberId, role }) => {
        const roleId = roleByKey.get(role);
        if (roleId === undefined) throw new Error(`seed: missing role ${role}`);
        return { tenantId: SECOND_TENANT_ID, memberId, roleId };
      }),
    );

    await tx.insert(schema.maintenanceCategories).values([
      {
        id: CATEGORY_PLUMBING,
        tenantId: SECOND_TENANT_ID,
        nameAr: 'سباكة',
        nameEn: 'Plumbing',
        defaultPriority: 'high',
        sort: 0,
      },
      {
        id: CATEGORY_ELECTRICAL,
        tenantId: SECOND_TENANT_ID,
        nameAr: 'كهرباء',
        nameEn: 'Electrical',
        defaultPriority: 'critical',
        sort: 1,
      },
    ]);

    await tx.insert(schema.properties).values({
      id: PROPERTY_ID,
      tenantId: SECOND_TENANT_ID,
      name: 'حدائق المعادي',
      code: 'MAADI-GARDENS',
      address: '٤ شارع ٧٧، المعادي',
      city: 'Cairo',
    });

    await tx.insert(schema.buildings).values({
      id: BUILDING_ID,
      tenantId: SECOND_TENANT_ID,
      propertyId: PROPERTY_ID,
      name: 'بلوك G',
      floors: 5,
    });

    await tx.insert(schema.units).values({
      id: UNIT_ID,
      tenantId: SECOND_TENANT_ID,
      buildingId: BUILDING_ID,
      label: 'G-201',
      floor: 2,
      bedrooms: 3,
      status: 'occupied',
    });

    await tx.insert(schema.unitMembers).values({
      tenantId: SECOND_TENANT_ID,
      unitId: UNIT_ID,
      memberId: MEMBER_IDS.resident,
      relation: 'tenant',
      isPrimary: true,
    });

    await tx.insert(schema.slaPolicies).values({
      id: POLICY_ID,
      tenantId: SECOND_TENANT_ID,
      name: 'السياسة الافتراضية',
      version: 1,
      isActive: true,
      responseMinutes: 60,
      resolutionMinutes: 480,
      criticalMultiplier: '0.50',
      highMultiplier: '0.75',
    });

    const code = await nextRequestCode(tx, SECOND_TENANT_ID);
    const createdAt = new Date('2026-11-30T09:00:00.000Z');

    await tx.insert(schema.maintenanceRequests).values({
      id: REQUEST_ID,
      tenantId: SECOND_TENANT_ID,
      code,
      propertyId: PROPERTY_ID,
      buildingIdSnapshot: BUILDING_ID,
      unitId: UNIT_ID,
      categoryId: CATEGORY_PLUMBING,
      requesterMemberId: MEMBER_IDS.resident,
      title: 'صنابير المطبخ تسرّب',
      description: 'الصنبور الرئيسي في المطبخ يسرّب ماءً على الدولاب أسفله.',
      status: 'pending',
      priority: 'high',
      source: 'web',
      createdAt,
      updatedAt: createdAt,
    });

    await tx.insert(schema.activityEvents).values({
      tenantId: SECOND_TENANT_ID,
      requestId: REQUEST_ID,
      type: 'created',
      actorMemberId: MEMBER_IDS.resident,
      data: { status: 'pending' },
      createdAt,
    });
  });

  return {
    created: true,
    tenantId: SECOND_TENANT_ID,
    organizationSlug: SECOND_SLUG,
    accounts: ACCOUNTS.length,
    requests: 1,
  };
}

/** Exported for the test and the printed credentials table. */
export const SECOND_ORGANIZATION_ACCOUNTS = ACCOUNTS;
