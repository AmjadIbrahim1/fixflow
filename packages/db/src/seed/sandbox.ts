import { randomBytes } from 'node:crypto';

import { SYSTEM_ROLES, uuidv7 } from '@fixflow/shared';
import { hash } from '@node-rs/argon2';

import * as schema from '../schema/index.js';
import { withTenant } from '../tenant.js';

import type { Database } from '../tenant.js';

/**
 * The sandbox tenant (P13-T6 / edgeCases Q99-Q100).
 *
 * A shared demo tenant has one fatal property: the first visitor who deletes a
 * request breaks the tour for everyone after them. Edge Q99 chose the other
 * design — **one temporary tenant per visitor** — and this file is that design.
 *
 * The rules it implements:
 *
 * 1. **Self-contained.** A new tenant gets the six system roles, one admin
 *    membership, a property/building/unit, categories, and an SLA policy, so the
 *    tour has something to click without touching the demo tenant.
 * 2. **Expiring by data, not by a second table.** The expiry and the request
 *    quota live in `organizations.settings.sandbox`. That table is already read
 *    by the cross-tenant discovery role, so the worker's sweep can find expired
 *    sandboxes without a migration, a new grant, or a cron of its own.
 * 3. **A real login, not a handed-out session.** The response carries the
 *    address and a one-time random password; the visitor signs in through the
 *    normal endpoint. That is what the plan's verify line means by "a sandbox
 *    login works", and it exercises the same code path a real user does.
 * 4. **No mail can escape accidentally.** The address is `@sandbox.demo` — a
 *    domain that cannot receive — so even a live provider has nobody to deliver
 *    to. Since 2026-12-06 the second guard is the operator's own choice:
 *    `MAIL_DRIVER=none` silences the worker, while `resend` really sends (a public
 *    demo should pick `none`; this repository's own demo uses Resend to exercise
 *    the provider). Two independent reasons a stranger is never mailed.
 */

/** How long a visitor's tenant lives. Six hours covers a working session. */
export const SANDBOX_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Requests one sandbox may create (edge Q100).
 *
 * Small on purpose: the tour needs a handful, and a script that files ten
 * thousand would be a free load generator on the demo host. Per tenant, not
 * per deployment, so one visitor's quota cannot spend another's.
 */
export const SANDBOX_REQUEST_QUOTA = 25;

/** Every sandbox slug starts with this, so the demo data is greppable. */
export const SANDBOX_SLUG_PREFIX = 'sandbox-';

/** Attributes the secret part of the generated password (24 base64url chars). */
const PASSWORD_BYTES = 18;

const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export interface SandboxOptions {
  /** Injected so a test can pin the clock and read the expiry it expects. */
  now?: Date;
  ttlMs?: number;
  requestQuota?: number;
}

/** What the visitor needs to start a session, returned exactly once. */
export interface SandboxCredentials {
  tenantId: string;
  organizationName: string;
  organizationSlug: string;
  email: string;
  password: string;
  /** ISO instant after which the sweep removes this tenant. */
  expiresAt: string;
  /** Requests this sandbox may still create. */
  requestQuota: number;
}

/** The stored shape, so the sweep and the quota check read the same keys. */
interface SandboxSettings {
  expiresAt: string;
  requestQuota: number;
}

/** Default SLA so a sandbox request gets a clock and a badge like the demo does. */
const SLA_RESPONSE_MINUTES = 60;
const SLA_RESOLUTION_MINUTES = 480;

/**
 * Creates one sandbox tenant and returns its login.
 *
 * Ids are generated rather than fixed: two visitors are two tenants, and the
 * demo seed's fixed ids exist for the opposite reason (re-runnability).
 */
export async function createSandboxTenant(
  db: Database,
  options: SandboxOptions = {},
): Promise<SandboxCredentials> {
  const now = options.now ?? new Date();
  const ttlMs = options.ttlMs ?? SANDBOX_TTL_MS;
  const requestQuota = options.requestQuota ?? SANDBOX_REQUEST_QUOTA;
  const expiresAt = new Date(now.getTime() + ttlMs);

  const tenantId = uuidv7();
  const userId = uuidv7();
  const memberId = uuidv7();
  const propertyId = uuidv7();
  const buildingId = uuidv7();
  const unitId = uuidv7();
  const policyId = uuidv7();
  const plumbingCategoryId = uuidv7();
  const electricalCategoryId = uuidv7();

  /**
   * Eight base64url characters of the tenant id, not a counter.
   *
   * The slug is public (it is in the URL and the directory), so it must not be
   * guessable from another sandbox's — and it must stay inside the slug CHECK
   * (`^[a-z0-9]+(-[a-z0-9]+)*$`), which lowercase hex satisfies.
   */
  const suffix = tenantId.replaceAll('-', '').slice(-10);
  const slug = `${SANDBOX_SLUG_PREFIX}${suffix}`;
  const email = `visitor-${suffix}@sandbox.demo`;
  const password = randomBytes(PASSWORD_BYTES).toString('base64url');

  const passwordHash = await hash(password, ARGON2_OPTIONS);

  const settings = {
    demo: true,
    sandbox: { expiresAt: expiresAt.toISOString(), requestQuota } satisfies SandboxSettings,
  };

  await db.insert(schema.users).values({
    id: userId,
    email,
    passwordHash,
    name: 'زائر تجريبي',
    locale: 'ar',
    // The address cannot receive mail, and demo mode sends none anyway; marking
    // it verified is what lets the visitor sign in immediately.
    emailVerifiedAt: now,
  });

  await withTenant(db, tenantId, async (tx) => {
    await tx.insert(schema.organizations).values({
      id: tenantId,
      name: 'مساحة تجريبية',
      slug,
      timezone: 'Africa/Cairo',
      settings,
    });

    await tx.insert(schema.organizationDirectory).values({
      organizationId: tenantId,
      name: 'مساحة تجريبية',
      slug,
    });

    const createdRoles = await tx
      .insert(schema.roles)
      .values(
        SYSTEM_ROLES.map((definition) => ({
          tenantId,
          name: definition.name,
          description: definition.description,
          isSystem: true,
          systemKey: definition.key,
        })),
      )
      .returning({ id: schema.roles.id, systemKey: schema.roles.systemKey });

    await tx.insert(schema.rolePermissions).values(
      createdRoles.flatMap((role) => {
        const definition = SYSTEM_ROLES.find((candidate) => candidate.key === role.systemKey);
        return (definition?.grants ?? []).map((grant) => ({
          tenantId,
          roleId: role.id,
          permissionKey: grant.permission,
          effect: grant.effect,
        }));
      }),
    );

    const orgAdminRole = createdRoles.find((role) => role.systemKey === 'org_admin');
    if (orgAdminRole === undefined) throw new Error('sandbox: org_admin role was not created');

    await tx.insert(schema.organizationMembers).values({
      id: memberId,
      tenantId,
      userId,
      status: 'active',
      joinedAt: now,
    });

    await tx.insert(schema.memberRoles).values({
      tenantId,
      memberId,
      roleId: orgAdminRole.id,
    });

    await tx.insert(schema.maintenanceCategories).values([
      {
        id: plumbingCategoryId,
        tenantId,
        nameAr: 'سباكة',
        nameEn: 'Plumbing',
        defaultPriority: 'high',
        sort: 0,
      },
      {
        id: electricalCategoryId,
        tenantId,
        nameAr: 'كهرباء',
        nameEn: 'Electrical',
        defaultPriority: 'critical',
        sort: 1,
      },
    ]);

    await tx.insert(schema.properties).values({
      id: propertyId,
      tenantId,
      name: 'المبنى التجريبي',
      code: 'SANDBOX-1',
      address: 'شارع تجريبي',
      city: 'Cairo',
    });

    await tx.insert(schema.buildings).values({
      id: buildingId,
      tenantId,
      propertyId,
      name: 'بلوك A',
      floors: 3,
    });

    await tx.insert(schema.units).values({
      id: unitId,
      tenantId,
      buildingId,
      label: 'A-101',
      floor: 1,
      bedrooms: 2,
      status: 'occupied',
    });

    /**
     * The admin is also linked to the unit.
     *
     * Filing a request needs a unit the caller is attached to, and one membership
     * with two links (role + unit) is cheaper than inventing a resident account
     * nobody logs in as.
     */
    await tx.insert(schema.unitMembers).values({
      tenantId,
      unitId,
      memberId,
      relation: 'owner',
      isPrimary: true,
    });

    await tx.insert(schema.slaPolicies).values({
      id: policyId,
      tenantId,
      name: 'السياسة الافتراضية',
      version: 1,
      isActive: true,
      responseMinutes: SLA_RESPONSE_MINUTES,
      resolutionMinutes: SLA_RESOLUTION_MINUTES,
      criticalMultiplier: '0.50',
      highMultiplier: '0.75',
    });
  });

  return {
    tenantId,
    organizationName: 'مساحة تجريبية',
    organizationSlug: slug,
    email,
    password,
    expiresAt: expiresAt.toISOString(),
    requestQuota,
  };
}
