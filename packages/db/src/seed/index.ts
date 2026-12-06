import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SYSTEM_ROLES } from '@fixflow/shared';
import { hash } from '@node-rs/argon2';
import { config as loadDotenv } from 'dotenv';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { nextInvoiceNumber, nextRequestCode } from '../index.js';
import * as schema from '../schema/index.js';
import { withTenant } from '../tenant.js';

import {
  SECOND_ORGANIZATION_ACCOUNTS,
  seedSecondOrganization,
  secondOrganizationSummary,
} from './second-organization.js';

import type { Database } from '../tenant.js';

/**
 * The demo tenant (P13-T6).
 *
 * This file was referenced by `db:seed` from the beginning and did not exist —
 * the gap recorded in `project.md` §9 — so the plan's "demo seed" had no
 * implementation to run. It now does, and it is the *only* way the demo data is
 * created: nothing here is hand-written SQL a reader cannot audit.
 *
 * Three properties are deliberate:
 *
 * 1. **Idempotent.** Every id is a constant, and the first thing `seedDemo`
 *    does is read the tenant under its own id. A second run is a no-op that
 *    prints the same counts, which is exactly the plan's verify command
 *    ("`pnpm db:seed` twice → same row counts").
 * 2. **Realistic, not empty.** One tenant with a property, a building, three
 *    units, five categories, five requests at different stages, two work
 *    orders, a vendor with a quote waiting for a decision, an SLA policy with
 *    live clocks, and one draft invoice — so every screen has something to show
 *    and every role has something to click.
 * 3. **The passwords are public on purpose.** These are demo accounts in a
 *    local database, named `*@nile.demo`, and the seed refuses to run under
 *    `NODE_ENV=production` unless `SEED_ALLOW_PRODUCTION` is set — the same
 *    guard shape the project uses for published credentials.
 */

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Fixed ids.
 *
 * A UUID literal rather than `uuidv7()` is what makes the seed re-runnable: the
 * tenant is found by id, not by a slug the policies would have to expose. They
 * are valid v7-shaped values (version nibble `7`, variant `8`) so nothing that
 * inspects the shape is surprised.
 */
export const DEMO_TENANT_ID = '018f0000-0000-7000-8000-000000000001';

const USER_IDS = {
  admin: '018f0000-0000-7000-8000-000000000101',
  manager: '018f0000-0000-7000-8000-000000000102',
  technician: '018f0000-0000-7000-8000-000000000103',
  technicianTwo: '018f0000-0000-7000-8000-000000000104',
  resident: '018f0000-0000-7000-8000-000000000105',
  employee: '018f0000-0000-7000-8000-000000000106',
  vendor: '018f0000-0000-7000-8000-000000000107',
  pending: '018f0000-0000-7000-8000-000000000108',
} as const;

/** The one password every demo account uses. Printed by the seed. */
export const DEMO_PASSWORD = 'FixFlow!Demo2026';

/** The accounts, their role, and what each one exists to demonstrate. */
export const DEMO_ACCOUNTS = [
  {
    key: 'admin',
    id: USER_IDS.admin,
    email: 'admin@nile.demo',
    name: 'منى عبد الرحمن',
    role: 'org_admin',
    locale: 'ar',
    note: 'كل الصلاحيات: الأعضاء، الأدوار، الإعدادات، الفواتير',
  },
  {
    key: 'manager',
    id: USER_IDS.manager,
    email: 'manager@nile.demo',
    name: 'كريم فؤاد',
    role: 'manager',
    locale: 'ar',
    note: 'قائمة الطلبات، التخصيص، أوامر العمل، الموردون والتقارير',
  },
  {
    key: 'technician',
    id: USER_IDS.technician,
    email: 'tech@nile.demo',
    name: 'حسن سيد',
    role: 'technician',
    locale: 'ar',
    note: '«مهامي»: أوامر العمل المسندة إليه وتنفيذها',
  },
  {
    key: 'technicianTwo',
    id: USER_IDS.technicianTwo,
    email: 'tech2@nile.demo',
    name: 'أحمد علي',
    role: 'technician',
    locale: 'en',
    note: 'فني ثانٍ، لتجربة التوزيع والتحميل',
  },
  {
    key: 'resident',
    id: USER_IDS.resident,
    email: 'resident@nile.demo',
    name: 'سارة محمود',
    role: 'resident',
    locale: 'ar',
    note: 'مقيمة في A-101: تنشئ طلبات وترى طلباتها فقط',
  },
  {
    key: 'employee',
    id: USER_IDS.employee,
    email: 'employee@nile.demo',
    name: 'ياسمين خالد',
    role: 'employee',
    locale: 'en',
    note: 'موظفة: تنشئ طلبات وتتابع طلباتها',
  },
  {
    key: 'vendor',
    id: USER_IDS.vendor,
    email: 'vendor@nile.demo',
    name: 'ACME Maintenance',
    role: 'vendor',
    locale: 'en',
    note: 'مورّد مرتبط بشركة ACME: يستلم أوامر العمل الخارجية',
  },
  {
    key: 'pending',
    id: USER_IDS.pending,
    email: 'pending@nile.demo',
    name: 'طارق سمير',
    role: 'employee',
    locale: 'ar',
    pending: true,
    note: 'عضوية «قيد الانتظار» لرؤية شاشة الموافقة',
  },
] as const satisfies readonly {
  key: string;
  id: string;
  email: string;
  name: string;
  role: string;
  locale: 'ar' | 'en';
  pending?: boolean;
  note: string;
}[];

/** Argon2id parameters, matching `apps/api/src/modules/auth/password.ts`. */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

/**
 * The slice of data the demo tenant gets.
 *
 * Kept as plain constants so the test can assert against the same numbers the
 * screen shows instead of hard-coding a second copy.
 */
const CATEGORIES = [
  { key: 'plumbing', ar: 'سباكة', en: 'Plumbing', priority: 'high' },
  { key: 'electrical', ar: 'كهرباء', en: 'Electrical', priority: 'critical' },
  { key: 'hvac', ar: 'تكييف وتبريد', en: 'HVAC', priority: 'medium' },
  { key: 'elevators', ar: 'مصاعد', en: 'Elevators', priority: 'high' },
  { key: 'cleaning', ar: 'نظافة', en: 'Cleaning', priority: 'low' },
] as const;

export interface SeedSummary {
  tenantId: string;
  organizationSlug: string;
  /** How many demo organizations exist: 1 before P13-T6, 2 after it. */
  organizations: number;
  accounts: number;
  memberships: number;
  roles: number;
  categories: number;
  properties: number;
  buildings: number;
  units: number;
  requests: number;
  workOrders: number;
  vendors: number;
  quotes: number;
  invoices: number;
  slaPolicies: number;
  created: boolean;
}

interface RowIds {
  adminMember: string;
  managerMember: string;
  technicianMember: string;
  technicianTwoMember: string;
  residentMember: string;
  employeeMember: string;
  vendorMember: string;
  propertyId: string;
  buildingId: string;
  unitA101: string;
  unitA102: string;
  unitA103: string;
  categoryIds: Record<string, string>;
  vendorId: string;
  policyId: string;
}

/** Deterministic member ids: the seed and its test can name the same row. */
const MEMBER_IDS = {
  admin: '018f0000-0000-7000-8002-000000000101',
  manager: '018f0000-0000-7000-8002-000000000102',
  technician: '018f0000-0000-7000-8002-000000000103',
  technicianTwo: '018f0000-0000-7000-8002-000000000104',
  resident: '018f0000-0000-7000-8002-000000000105',
  employee: '018f0000-0000-7000-8002-000000000106',
  vendor: '018f0000-0000-7000-8002-000000000107',
} as const;

const PROPERTY_ID = '018f0000-0000-7000-8003-000000000001';
const BUILDING_ID = '018f0000-0000-7000-8003-000000000002';
const UNIT_A101 = '018f0000-0000-7000-8003-000000000101';
const UNIT_A102 = '018f0000-0000-7000-8003-000000000102';
const UNIT_A103 = '018f0000-0000-7000-8003-000000000103';

const CATEGORY_IDS = {
  plumbing: '018f0000-0000-7000-8004-000000000001',
  electrical: '018f0000-0000-7000-8004-000000000002',
  hvac: '018f0000-0000-7000-8004-000000000003',
  elevators: '018f0000-0000-7000-8004-000000000004',
  cleaning: '018f0000-0000-7000-8004-000000000005',
} as const;

/**
 * Returns whether the demo tenant already exists.
 *
 * Read under the tenant's own id: the isolation policy keys `organizations` on
 * its primary key, so this is the only way to ask the question without
 * `BYPASSRLS` — and bypassing RLS to seed is how a demo row ends up in a table
 * the application cannot see.
 */
async function tenantExists(db: Database): Promise<boolean> {
  return withTenant(db, DEMO_TENANT_ID, async (tx) => {
    const rows = await tx
      .select({ id: schema.organizations.id })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, DEMO_TENANT_ID))
      .limit(1);
    return rows.length > 0;
  });
}

/** Counts that must be identical after a second run. */
export async function demoSummary(db: Database): Promise<SeedSummary> {
  // Read outside the tenant context: the isolation policy would hide every row of
  // the second organization from a transaction scoped to the first.
  const second = await secondOrganizationSummary(db);

  return withTenant(db, DEMO_TENANT_ID, async (tx) => {
    const [organization] = await tx
      .select({ slug: schema.organizations.slug })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, DEMO_TENANT_ID));

    /**
     * Sequential, not `Promise.all`, and always filtered by `tenant_id`.
     *
     * Two separate reasons:
     *
     * - A Drizzle transaction owns **one** pg client, so twelve concurrent selects
     *   are twelve statements on the same connection — which pg 8 reports as
     *   "client.query() when the client is already executing a query" and pg 9
     *   removes entirely.
     * - The policies use `FORCE ROW LEVEL SECURITY`, but the owner role connects as
     *   a superuser in the development container and a superuser bypasses RLS — so
     *   a bare count reported every tenant in the database. The predicate makes the
     *   summary true whichever role ran it.
     */
    const memberships = await tx
      .select({ id: schema.organizationMembers.id })
      .from(schema.organizationMembers)
      .where(eq(schema.organizationMembers.tenantId, DEMO_TENANT_ID));
    const roles = await tx
      .select({ id: schema.roles.id })
      .from(schema.roles)
      .where(eq(schema.roles.tenantId, DEMO_TENANT_ID));
    const categories = await tx
      .select({ id: schema.maintenanceCategories.id })
      .from(schema.maintenanceCategories)
      .where(eq(schema.maintenanceCategories.tenantId, DEMO_TENANT_ID));
    const properties = await tx
      .select({ id: schema.properties.id })
      .from(schema.properties)
      .where(eq(schema.properties.tenantId, DEMO_TENANT_ID));
    const buildings = await tx
      .select({ id: schema.buildings.id })
      .from(schema.buildings)
      .where(eq(schema.buildings.tenantId, DEMO_TENANT_ID));
    const units = await tx
      .select({ id: schema.units.id })
      .from(schema.units)
      .where(eq(schema.units.tenantId, DEMO_TENANT_ID));
    const requests = await tx
      .select({ id: schema.maintenanceRequests.id })
      .from(schema.maintenanceRequests)
      .where(eq(schema.maintenanceRequests.tenantId, DEMO_TENANT_ID));
    const workOrders = await tx
      .select({ id: schema.workOrders.id })
      .from(schema.workOrders)
      .where(eq(schema.workOrders.tenantId, DEMO_TENANT_ID));
    const vendors = await tx
      .select({ id: schema.vendors.id })
      .from(schema.vendors)
      .where(eq(schema.vendors.tenantId, DEMO_TENANT_ID));
    const quotes = await tx
      .select({ id: schema.vendorQuotes.id })
      .from(schema.vendorQuotes)
      .where(eq(schema.vendorQuotes.tenantId, DEMO_TENANT_ID));
    const invoices = await tx
      .select({ id: schema.invoices.id })
      .from(schema.invoices)
      .where(eq(schema.invoices.tenantId, DEMO_TENANT_ID));
    const slaPolicies = await tx
      .select({ id: schema.slaPolicies.id })
      .from(schema.slaPolicies)
      .where(eq(schema.slaPolicies.tenantId, DEMO_TENANT_ID));

    return {
      tenantId: DEMO_TENANT_ID,
      organizationSlug: organization?.slug ?? 'nile-facilities',
      // The pending account has a user but a membership row too, so accounts is
      // the user count, which lives outside the tenant policy.
      accounts: DEMO_ACCOUNTS.length,
      memberships: memberships.length,
      roles: roles.length,
      categories: categories.length,
      properties: properties.length,
      buildings: buildings.length,
      units: units.length,
      requests: requests.length,
      workOrders: workOrders.length,
      vendors: vendors.length,
      quotes: quotes.length,
      invoices: invoices.length,
      slaPolicies: slaPolicies.length,
      // The second organization lives in `second-organization.ts`; its accounts
      // are the only probe that can say whether it exists without a second
      // cross-tenant read.
      organizations: second.accounts > 0 ? 2 : 1,
      created: false,
    };
  });
}

/**
 * Creates the demo tenant and every row it needs.
 *
 * One transaction: a half-seeded tenant is worse than none, because the seed's
 * idempotency key is "the tenant exists" — a crash halfway would make the next
 * run a no-op on broken data.
 */
export async function seedDemo(db: Database): Promise<SeedSummary> {
  if (await tenantExists(db)) {
    return { ...(await demoSummary(db)), created: false };
  }

  // Hashing is the expensive part and is independent of the transaction; one
  // hash serves every account, which is the point of a shared demo password.
  const passwordHash = await hash(DEMO_PASSWORD, ARGON2_OPTIONS);

  await db
    .insert(schema.users)
    .values(
      DEMO_ACCOUNTS.map((account) => ({
        id: account.id,
        email: account.email,
        passwordHash,
        name: account.name,
        locale: account.locale,
        // A demo account is verified: nobody is sitting in front of the demo
        // mailbox, and the seed's job is a workspace that works on first login.
        emailVerifiedAt: new Date('2026-11-01T08:00:00.000Z'),
      })),
    )
    /**
     * Belt and braces for the one row the tenant check cannot see.
     *
     * If a previous run created the users and then failed before the tenant
     * commit, the next run must repair rather than die on a duplicate key.
     */
    .onConflictDoNothing();

  await withTenant(db, DEMO_TENANT_ID, async (tx) => {
    const now = new Date('2026-12-01T08:00:00.000Z');

    await tx.insert(schema.organizations).values({
      id: DEMO_TENANT_ID,
      name: 'نايل للمرافق',
      slug: 'nile-facilities',
      timezone: 'Africa/Cairo',
      settings: { demo: true },
    });

    await tx.insert(schema.organizationDirectory).values({
      organizationId: DEMO_TENANT_ID,
      name: 'نايل للمرافق',
      slug: 'nile-facilities',
    });

    const createdRoles = await tx
      .insert(schema.roles)
      .values(
        SYSTEM_ROLES.map((definition) => ({
          tenantId: DEMO_TENANT_ID,
          name: definition.name,
          description: definition.description,
          isSystem: true,
          systemKey: definition.key,
        })),
      )
      .returning({ id: schema.roles.id, systemKey: schema.roles.systemKey });

    const roleByKey = new Map(createdRoles.map((role) => [role.systemKey ?? '', role.id]));

    await tx.insert(schema.rolePermissions).values(
      createdRoles.flatMap((role) => {
        const definition = SYSTEM_ROLES.find((candidate) => candidate.key === role.systemKey);
        return (definition?.grants ?? []).map((grant) => ({
          tenantId: DEMO_TENANT_ID,
          roleId: role.id,
          permissionKey: grant.permission,
          effect: grant.effect,
        }));
      }),
    );

    const memberships = await tx
      .insert(schema.organizationMembers)
      .values([
        {
          id: MEMBER_IDS.admin,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.admin,
          status: 'active',
          joinedAt: now,
        },
        {
          id: MEMBER_IDS.manager,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.manager,
          status: 'active',
          joinedAt: now,
        },
        {
          id: MEMBER_IDS.technician,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.technician,
          status: 'active',
          joinedAt: now,
        },
        {
          id: MEMBER_IDS.technicianTwo,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.technicianTwo,
          status: 'active',
          joinedAt: now,
        },
        {
          id: MEMBER_IDS.resident,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.resident,
          status: 'active',
          joinedAt: now,
        },
        {
          id: MEMBER_IDS.employee,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.employee,
          status: 'active',
          joinedAt: now,
        },
        {
          id: MEMBER_IDS.vendor,
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.vendor,
          status: 'active',
          joinedAt: now,
        },
        {
          tenantId: DEMO_TENANT_ID,
          userId: USER_IDS.pending,
          status: 'pending',
          joinedAt: null,
        },
      ])
      .returning({ id: schema.organizationMembers.id, userId: schema.organizationMembers.userId });

    const memberByUser = new Map(memberships.map((row) => [row.userId, row.id]));

    const roleAssignment = [
      { user: USER_IDS.admin, role: 'org_admin' },
      { user: USER_IDS.manager, role: 'manager' },
      { user: USER_IDS.technician, role: 'technician' },
      { user: USER_IDS.technicianTwo, role: 'technician' },
      { user: USER_IDS.resident, role: 'resident' },
      { user: USER_IDS.employee, role: 'employee' },
      { user: USER_IDS.vendor, role: 'vendor' },
      { user: USER_IDS.pending, role: 'employee' },
    ] as const;

    await tx.insert(schema.memberRoles).values(
      roleAssignment.map(({ user, role }) => {
        const memberId = memberByUser.get(user);
        const roleId = roleByKey.get(role);
        if (!memberId || !roleId) throw new Error(`seed: missing member/role for ${role}`);
        return { tenantId: DEMO_TENANT_ID, memberId, roleId };
      }),
    );

    const rowIds: RowIds = {
      adminMember: MEMBER_IDS.admin,
      managerMember: MEMBER_IDS.manager,
      technicianMember: MEMBER_IDS.technician,
      technicianTwoMember: MEMBER_IDS.technicianTwo,
      residentMember: MEMBER_IDS.resident,
      employeeMember: MEMBER_IDS.employee,
      vendorMember: MEMBER_IDS.vendor,
      propertyId: PROPERTY_ID,
      buildingId: BUILDING_ID,
      unitA101: UNIT_A101,
      unitA102: UNIT_A102,
      unitA103: UNIT_A103,
      categoryIds: { ...CATEGORY_IDS },
      vendorId: '018f0000-0000-7000-8005-000000000001',
      policyId: '018f0000-0000-7000-8006-000000000001',
    };

    await tx.insert(schema.maintenanceCategories).values(
      CATEGORIES.map((category, index) => ({
        id: CATEGORY_IDS[category.key],
        tenantId: DEMO_TENANT_ID,
        nameAr: category.ar,
        nameEn: category.en,
        defaultPriority: category.priority,
        sort: index,
      })),
    );

    await tx.insert(schema.properties).values({
      id: PROPERTY_ID,
      tenantId: DEMO_TENANT_ID,
      name: 'برج النيل',
      code: 'NILE-TOWER',
      address: '١٢ شارع النيل، المعادي',
      city: 'Cairo',
    });

    await tx.insert(schema.buildings).values({
      id: BUILDING_ID,
      tenantId: DEMO_TENANT_ID,
      propertyId: PROPERTY_ID,
      name: 'بلوك A',
      floors: 8,
    });

    await tx.insert(schema.units).values([
      {
        id: UNIT_A101,
        tenantId: DEMO_TENANT_ID,
        buildingId: BUILDING_ID,
        label: 'A-101',
        floor: 1,
        bedrooms: 3,
        status: 'occupied',
      },
      {
        id: UNIT_A102,
        tenantId: DEMO_TENANT_ID,
        buildingId: BUILDING_ID,
        label: 'A-102',
        floor: 1,
        bedrooms: 2,
        status: 'occupied',
      },
      {
        id: UNIT_A103,
        tenantId: DEMO_TENANT_ID,
        buildingId: BUILDING_ID,
        label: 'A-103',
        floor: 1,
        bedrooms: 2,
        status: 'vacant',
      },
    ]);

    await tx.insert(schema.unitMembers).values({
      tenantId: DEMO_TENANT_ID,
      unitId: UNIT_A101,
      memberId: MEMBER_IDS.resident,
      relation: 'owner',
      isPrimary: true,
    });

    /**
     * One active default SLA policy.
     *
     * Without it a request simply has no clock (`MaintenanceService` says so in
     * a comment), which would make the demo's SLA badges and the overdue queue
     * empty for a reason that looks like a bug. Response 60 minutes, resolution
     * 8 hours, with the shipped multipliers for critical and high.
     */
    await tx.insert(schema.slaPolicies).values({
      id: rowIds.policyId,
      tenantId: DEMO_TENANT_ID,
      name: 'السياسة الافتراضية',
      version: 1,
      isActive: true,
      responseMinutes: 60,
      resolutionMinutes: 480,
      // A multiplier shrinks the window for urgent work: 0.50 means a critical
      // request has half the time, which is the only direction the check allows
      // (`> 0 and <= 1`).
      criticalMultiplier: '0.50',
      highMultiplier: '0.75',
    });

    const requestOneId = '018f0000-0000-7000-8007-000000000001';
    const requestTwoId = '018f0000-0000-7000-8007-000000000002';
    const requestThreeId = '018f0000-0000-7000-8007-000000000003';
    const requestFourId = '018f0000-0000-7000-8007-000000000004';
    const requestFiveId = '018f0000-0000-7000-8007-000000000005';

    /**
     * Five requests, one per stage the product can be in.
     *
     * The codes come from the real allocator (`nextRequestCode`), not from
     * literals: the counter then already points past them, so the first request
     * a visitor creates is `REQ-000006` and never collides.
     */
    const requests = [
      {
        id: requestOneId,
        requester: MEMBER_IDS.resident,
        unitId: UNIT_A101,
        categoryId: CATEGORY_IDS.plumbing,
        title: 'تسريب مياه في حمام الشقة',
        description: 'الماء يقطر من تحت الحوض باستمرار ويبلل أرضية الحمام.',
        status: 'pending',
        priority: 'high',
        createdAt: new Date('2026-12-01T09:15:00.000Z'),
      },
      {
        id: requestTwoId,
        requester: MEMBER_IDS.employee,
        unitId: null,
        categoryId: CATEGORY_IDS.electrical,
        title: 'انقطاع الكهرباء في ممر الدور الأول',
        description: 'لمبات الممر لا تعمل منذ أمس، والمفتاح الرئيسي سليم.',
        status: 'assigned',
        priority: 'critical',
        createdAt: new Date('2026-12-01T11:40:00.000Z'),
      },
      {
        id: requestThreeId,
        requester: MEMBER_IDS.resident,
        unitId: UNIT_A101,
        categoryId: CATEGORY_IDS.hvac,
        title: 'المكيف لا يبرد',
        description: 'المكيف يعمل لكن الهواء غير بارد، ودرجة الحرارة مرتفعة.',
        status: 'in_progress',
        priority: 'medium',
        createdAt: new Date('2026-12-02T08:05:00.000Z'),
      },
      {
        id: requestFourId,
        requester: MEMBER_IDS.resident,
        unitId: UNIT_A101,
        categoryId: CATEGORY_IDS.plumbing,
        title: 'خلاط المطبخ مكسور',
        description: 'الخلاط لا يغلق والماء يستمر في النزول.',
        status: 'waiting_parts',
        priority: 'medium',
        createdAt: new Date('2026-12-02T10:20:00.000Z'),
      },
      {
        id: requestFiveId,
        requester: MEMBER_IDS.employee,
        unitId: null,
        categoryId: CATEGORY_IDS.cleaning,
        title: 'تنظيف السطح بعد أعمال الصيانة',
        description: 'بقايا مواد بناء على السطح تحتاج تنظيفاً.',
        status: 'resolved',
        priority: 'low',
        createdAt: new Date('2026-11-28T13:00:00.000Z'),
        resolvedAt: new Date('2026-11-29T15:30:00.000Z'),
      },
    ] as const;

    for (const request of requests) {
      const code = await nextRequestCode(tx, DEMO_TENANT_ID);
      await tx.insert(schema.maintenanceRequests).values({
        id: request.id,
        tenantId: DEMO_TENANT_ID,
        code,
        propertyId: PROPERTY_ID,
        buildingIdSnapshot: request.unitId === null ? null : BUILDING_ID,
        unitId: request.unitId,
        categoryId: request.categoryId,
        requesterMemberId: request.requester,
        title: request.title,
        description: request.description,
        status: request.status,
        priority: request.priority,
        source: request.requester === MEMBER_IDS.employee ? 'staff' : 'web',
        createdAt: request.createdAt,
        updatedAt: request.createdAt,
        ...('resolvedAt' in request ? { resolvedAt: request.resolvedAt } : {}),
      });
    }

    await tx.insert(schema.activityEvents).values([
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestOneId,
        type: 'created',
        actorMemberId: MEMBER_IDS.resident,
        data: { status: 'pending' },
        createdAt: new Date('2026-12-01T09:15:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestTwoId,
        type: 'created',
        actorMemberId: MEMBER_IDS.employee,
        data: { status: 'pending' },
        createdAt: new Date('2026-12-01T11:40:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestTwoId,
        type: 'status_changed',
        actorMemberId: MEMBER_IDS.manager,
        data: { from: 'pending', to: 'assigned', permission: 'request.assign' },
        createdAt: new Date('2026-12-01T12:10:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestThreeId,
        type: 'created',
        actorMemberId: MEMBER_IDS.resident,
        data: { status: 'pending' },
        createdAt: new Date('2026-12-02T08:05:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestThreeId,
        type: 'work_order_status_changed',
        actorMemberId: MEMBER_IDS.technician,
        data: { from: 'assigned', to: 'in_progress' },
        createdAt: new Date('2026-12-02T09:30:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestFiveId,
        type: 'created',
        actorMemberId: MEMBER_IDS.employee,
        data: { status: 'pending' },
        createdAt: new Date('2026-11-28T13:00:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        requestId: requestFiveId,
        type: 'status_changed',
        actorMemberId: MEMBER_IDS.manager,
        data: { from: 'in_progress', to: 'resolved' },
        createdAt: new Date('2026-11-29T15:30:00.000Z'),
      },
    ]);

    await tx.insert(schema.requestComments).values({
      tenantId: DEMO_TENANT_ID,
      requestId: requestThreeId,
      authorMemberId: MEMBER_IDS.technician,
      body: 'تم فحص الوحدة الخارجية، وسيتم تغيير الفريون غداً.',
      visibility: 'public',
      createdAt: new Date('2026-12-02T10:00:00.000Z'),
    });

    /**
     * SLA clocks for the three open requests.
     *
     * The multipliers are the same numbers the policy states, applied the way
     * `packages/shared/src/sla.ts` applies them, so the badge on each request
     * agrees with the policy the manager sees in the editor.
     */
    const slaRows = [
      {
        requestId: requestOneId,
        startedAt: new Date('2026-12-01T09:15:00.000Z'),
        multiplier: '0.75',
      },
      {
        requestId: requestTwoId,
        startedAt: new Date('2026-12-01T11:40:00.000Z'),
        multiplier: '0.50',
      },
      {
        requestId: requestThreeId,
        startedAt: new Date('2026-12-02T08:05:00.000Z'),
        multiplier: '1.00',
      },
    ] as const;

    await tx.insert(schema.slaInstances).values(
      slaRows.map((row) => {
        const multiplier = Number(row.multiplier);
        const responseDueAt = new Date(row.startedAt.getTime() + 60 * multiplier * 60_000);
        const resolutionDueAt = new Date(row.startedAt.getTime() + 480 * multiplier * 60_000);

        return {
          requestId: row.requestId,
          tenantId: DEMO_TENANT_ID,
          policyId: rowIds.policyId,
          policyVersion: 1,
          priorityMultiplier: row.multiplier,
          startedAt: row.startedAt,
          responseDueAt,
          resolutionDueAt,
          nextCheckAt: responseDueAt,
        };
      }),
    );

    const workOrderOneId = '018f0000-0000-7000-8008-000000000001';
    const workOrderTwoId = '018f0000-0000-7000-8008-000000000002';
    const workOrderThreeId = '018f0000-0000-7000-8008-000000000003';

    await tx.insert(schema.workOrders).values([
      {
        id: workOrderOneId,
        tenantId: DEMO_TENANT_ID,
        requestId: requestTwoId,
        title: 'فحص لوحة الكهرباء واستبدال المفاتيح',
        status: 'assigned',
        scheduledAt: new Date('2026-12-03T09:00:00.000Z'),
        createdAt: new Date('2026-12-01T12:10:00.000Z'),
        updatedAt: new Date('2026-12-01T12:10:00.000Z'),
      },
      {
        id: workOrderTwoId,
        tenantId: DEMO_TENANT_ID,
        requestId: requestThreeId,
        title: 'صيانة وحدة التكييف',
        status: 'in_progress',
        startedAt: new Date('2026-12-02T09:30:00.000Z'),
        createdAt: new Date('2026-12-02T08:40:00.000Z'),
        updatedAt: new Date('2026-12-02T09:30:00.000Z'),
      },
      {
        id: workOrderThreeId,
        tenantId: DEMO_TENANT_ID,
        requestId: requestFiveId,
        title: 'تنظيف السطح',
        status: 'completed',
        startedAt: new Date('2026-11-29T13:00:00.000Z'),
        completedAt: new Date('2026-11-29T15:30:00.000Z'),
        createdAt: new Date('2026-11-28T13:30:00.000Z'),
        updatedAt: new Date('2026-11-29T15:30:00.000Z'),
      },
    ]);

    await tx.insert(schema.workOrderAssignments).values([
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderOneId,
        memberId: MEMBER_IDS.technician,
        role: 'lead',
        assignedAt: new Date('2026-12-01T12:10:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderOneId,
        memberId: MEMBER_IDS.technicianTwo,
        role: 'helper',
        assignedAt: new Date('2026-12-01T12:12:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderTwoId,
        memberId: MEMBER_IDS.technician,
        role: 'lead',
        assignedAt: new Date('2026-12-02T08:40:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderThreeId,
        memberId: MEMBER_IDS.technicianTwo,
        role: 'lead',
        assignedAt: new Date('2026-11-28T13:30:00.000Z'),
      },
    ]);

    await tx.insert(schema.workOrderTasks).values([
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderTwoId,
        position: 0,
        label: 'قياس ضغط الفريون',
        done: true,
        doneByMemberId: MEMBER_IDS.technician,
        doneAt: new Date('2026-12-02T09:45:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderTwoId,
        position: 1,
        label: 'تنظيف الفلاتر',
        done: true,
        doneByMemberId: MEMBER_IDS.technician,
        doneAt: new Date('2026-12-02T10:05:00.000Z'),
      },
      {
        tenantId: DEMO_TENANT_ID,
        workOrderId: workOrderTwoId,
        position: 2,
        label: 'إعادة شحن الفريون',
        done: false,
      },
    ]);

    await tx.insert(schema.workLogs).values({
      tenantId: DEMO_TENANT_ID,
      workOrderId: workOrderTwoId,
      authorMemberId: MEMBER_IDS.technician,
      minutes: 45,
      note: 'فحص الوحدة الداخلية والخارجية وتنظيف الفلاتر.',
      createdAt: new Date('2026-12-02T10:15:00.000Z'),
    });

    const vendorId = rowIds.vendorId;
    await tx.insert(schema.vendors).values({
      id: vendorId,
      tenantId: DEMO_TENANT_ID,
      name: 'ACME Maintenance',
      contactName: 'Hassan',
      email: 'quotes@acme.example.test',
      phone: '+20 100 000 0000',
      userId: USER_IDS.vendor,
      notes: 'مورّد معتمد لأعمال الكهرباء والتكييف.',
    });

    await tx.insert(schema.workOrderVendorAssignments).values({
      tenantId: DEMO_TENANT_ID,
      workOrderId: workOrderOneId,
      vendorId,
      assignedByMemberId: MEMBER_IDS.manager,
      assignedAt: new Date('2026-12-02T08:00:00.000Z'),
    });

    await tx.insert(schema.vendorQuotes).values({
      tenantId: DEMO_TENANT_ID,
      workOrderId: workOrderOneId,
      vendorId,
      amount: '1500.00',
      currency: 'EGP',
      status: 'submitted',
      note: 'يشمل استبدال المفاتيح والكابلات.',
      submittedAt: new Date('2026-12-02T08:30:00.000Z'),
      createdAt: new Date('2026-12-02T08:30:00.000Z'),
      updatedAt: new Date('2026-12-02T08:30:00.000Z'),
    });

    /**
     * One draft invoice on the completed job.
     *
     * Draft, not issued: issuing renders a PDF and stores it, which needs the
     * storage driver and is the visitor's job to try. A draft is what the billing
     * screen opens on and what the "issue" button lives on.
     */
    const invoiceNumber = await nextInvoiceNumber(tx, DEMO_TENANT_ID);
    const invoiceId = '018f0000-0000-7000-8009-000000000001';

    await tx.insert(schema.invoices).values({
      id: invoiceId,
      tenantId: DEMO_TENANT_ID,
      invoiceNumber,
      workOrderId: workOrderThreeId,
      createdByMemberId: MEMBER_IDS.manager,
      currency: 'EGP',
      subtotal: '1500.00',
      tax: '210.00',
      total: '1710.00',
      taxRateBasisPoints: 1400,
      status: 'draft',
      createdAt: new Date('2026-11-30T09:00:00.000Z'),
      updatedAt: new Date('2026-11-30T09:00:00.000Z'),
    });

    await tx.insert(schema.invoiceLines).values([
      {
        tenantId: DEMO_TENANT_ID,
        invoiceId,
        description: 'أعمال التنظيف — ٦ ساعات عمل',
        amount: '1200.00',
        position: 0,
      },
      {
        tenantId: DEMO_TENANT_ID,
        invoiceId,
        description: 'مواد ومستهلكات',
        amount: '300.00',
        position: 1,
      },
    ]);
  });

  /**
   * The second organization (P13-T6).
   *
   * Created after the first tenant commits, and given the same password hash: the
   * product's isolation claim is only demonstrable with two tenants, and the
   * plan asked for two.
   */
  await seedSecondOrganization(db, passwordHash);

  return { ...(await demoSummary(db)), created: true };
}

/**
 * CLI entry point: connects as the **owner** role.
 *
 * The owner can run DDL and the seed needs the same connection the migration
 * runner uses; the runtime role would be refused on `users`, which has no tenant
 * policy (it is a global identity).
 */
async function main(): Promise<void> {
  loadDotenv({ path: join(here, '..', '..', '..', '..', '.env'), quiet: true });

  if (process.env['NODE_ENV'] === 'production' && process.env['SEED_ALLOW_PRODUCTION'] !== 'true') {
    throw new Error(
      'refusing to seed demo accounts into production: set SEED_ALLOW_PRODUCTION=true to override',
    );
  }

  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is required to run the demo seed');

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 15_000 });
  const db = drizzle(pool, { schema });

  try {
    const summary = await seedDemo(db);
    const verb = summary.created ? 'created' : 'already present — nothing changed';
    // eslint-disable-next-line no-console -- a CLI is the one place stdout is the interface
    console.log(`demo tenant ${verb}`);
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(summary, null, 2));
    // eslint-disable-next-line no-console
    console.log(`\npassword for every account: ${DEMO_PASSWORD}`);
    for (const account of DEMO_ACCOUNTS) {
      // eslint-disable-next-line no-console
      console.log(`  ${account.role.padEnd(12)} ${account.email}`);
    }

    // The second organization's accounts are part of the demo credentials a
    // reviewer needs (P13-T6), and a list that omits half the logins is how a
    // reviewer concludes the second tenant does not exist.
    // eslint-disable-next-line no-console
    console.log(`\nsecond organization (${SECOND_ORGANIZATION_ACCOUNTS.length} accounts):`);
    for (const account of SECOND_ORGANIZATION_ACCOUNTS) {
      // eslint-disable-next-line no-console
      console.log(`  ${account.role.padEnd(12)} ${account.email}`);
    }
  } finally {
    await pool.end();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && /seed[\\/]index\.(ts|js)$/.test(process.argv[1]);

if (invokedDirectly) {
  await main();
}
