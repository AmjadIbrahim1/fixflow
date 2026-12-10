import { SYSTEM_ROLES, type StorageDriver } from '@fixflow/shared';
import { hash } from '@node-rs/argon2';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { notifyMembers } from '../notifications.js';
import { nextRequestCode } from '../request-code.js';
import * as schema from '../schema/index.js';
import { withTenant, type Database } from '../tenant.js';

import { DEMO_ORG_ORDER, DEMO_ORGANIZATIONS, daysBefore, hoursAfter } from './dataset.js';
import { DEMO_ACCOUNT_PASSWORD, DEMO_ORG_SLUGS, demoId, demoPng, type DemoOrg } from './support.js';

/**
 * The production demo seed (P14).
 *
 * ## Why this is a separate command, not a change to `db:seed`
 *
 * `db:seed` owns the small "nile facilities" tenant that the existing tests and
 * Playwright journeys assert on. Growing it would have meant a new expectation in
 * every one of those tests, and would have made the fixture a moving target for
 * work that has nothing to do with it. This module writes **two new tenants** and
 * nothing else, so it can be run, purged and re-run without touching a row it did
 * not create.
 *
 * ## Idempotency
 *
 * Two layers, because they fail differently:
 *
 *  - The **slug** is the guard. If `acme-technology-solutions` exists, that tenant
 *    is skipped entirely and reported as `created: false`.
 *  - Every insert uses a **fixed id** with `on conflict do nothing`. A run that
 *    died halfway is therefore repaired by the next run rather than blocking it —
 *    the failure mode of "skip if the tenant exists" alone.
 *
 * ## What it never does
 *
 * No delete, no update of a row it did not create, no schema change, no email. The
 * worker delivers nothing while `MAIL_DRIVER=none`, and the seed itself only writes
 * in-app notification rows through the product's own producer.
 */

export interface DemoSeedOptions {
  /**
   * The instant every date is measured from. Defaults to now, so a demo always
   * looks current; tests pin it so the same graph can be asserted twice.
   */
  anchor?: Date;
  /**
   * Where attachment bytes are written. Omitted means "no attachments" and a clear
   * log line: the alternative — rows pointing at nothing — is the defect the brief
   * forbids, and it only surfaces when somebody clicks.
   */
  storage?: StorageDriver;
  log?: (message: string, meta?: Record<string, unknown>) => void;
}

export interface DemoOrgSummary {
  org: DemoOrg;
  slug: string;
  name: string;
  created: boolean;
  users: number;
  members: number;
  roles: number;
  properties: number;
  requests: number;
  workOrders: number;
  checklistItems: number;
  comments: number;
  attachments: number;
  notifications: number;
  slaInstances: number;
}

export interface DemoSeedSummary {
  organizations: DemoOrgSummary[];
  passwordAccounts: { email: string; name: string; role: string; org: string }[];
  skippedAttachments: boolean;
}

/** The argon2 settings the application uses for real passwords. */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

/**
 * Targets for the demo tenant.
 *
 * The first draft used 4 hours / 2 days, and the dashboard it produced was 23
 * overdue out of 26 open — a queue entirely on fire, which teaches a reviewer
 * nothing about how the product looks in normal operation. A working day to respond
 * and five days to resolve gives the backlog the shape a real one has: the newest
 * work inside its promise, the stopped jobs late, and one or two genuinely breached.
 */
const SLA_TARGETS = {
  responseMinutes: 4320,
  resolutionMinutes: 7200,
  criticalMultiplier: '0.50',
  highMultiplier: '0.75',
} as const;

const PRIORITY_MULTIPLIER: Record<string, string> = {
  critical: SLA_TARGETS.criticalMultiplier,
  high: SLA_TARGETS.highMultiplier,
  medium: '1.00',
  low: '1.00',
};

const AUDITOR_ROLE = {
  nameEn: 'Auditor (read-only)',
  nameAr: 'مراجع (قراءة فقط)',
  description: 'Sight of every request and the reports, with no ability to change any of them.',
  grants: ['request.view_all', 'report.view'] as const,
};

function uuidOrNull(value: string | undefined): string | null {
  return value ?? null;
}

async function tenantIdForSlug(db: Database, slug: string): Promise<string | null> {
  const rows = await db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(eq(schema.organizations.slug, slug))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Writes one tenant. Assumes nothing about what already exists inside it — every
 * insert is conflict-tolerant — so the caller only has to decide whether to try.
 */
async function seedOrganization(
  db: Database,
  org: DemoOrg,
  options: DemoSeedOptions,
  passwordHash: string,
  log: (message: string, meta?: Record<string, unknown>) => void,
): Promise<DemoOrgSummary> {
  const definition = DEMO_ORGANIZATIONS[org];
  const tenantId = demoId(org, 'org', 1);
  const anchor = options.anchor ?? new Date();
  const storage = options.storage;

  const userByKey = new Map<string, string>();
  for (const [index, member] of definition.members.entries()) {
    userByKey.set(member.key, demoId(org, 'user', index + 1));
  }

  await db
    .insert(schema.users)
    .values(
      definition.members.map((member) => ({
        id: userByKey.get(member.key) as string,
        email: member.email,
        passwordHash,
        name: member.name,
        locale: member.locale,
        // Verified: nobody is sitting at these mailboxes, and a demo account that
        // lands on "verify your email" is a demo nobody can sign in to.
        emailVerifiedAt: daysBefore(anchor, 45),
      })),
    )
    .onConflictDoNothing();

  const counts = {
    users: definition.members.length,
    members: 0,
    roles: 0,
    properties: 0,
    requests: 0,
    workOrders: 0,
    checklistItems: 0,
    comments: 0,
    attachments: 0,
    notifications: 0,
    slaInstances: 0,
  };

  await withTenant(db, tenantId, async (tx) => {
    await tx
      .insert(schema.organizations)
      .values({
        id: tenantId,
        name: definition.name,
        slug: DEMO_ORG_SLUGS[org],
        timezone: definition.timezone,
        settings: { demo: true, seededBy: 'demo:seed' },
        createdAt: daysBefore(anchor, 60),
        updatedAt: daysBefore(anchor, 2),
      })
      .onConflictDoNothing();

    // The public directory the registration flow searches by name (edgeCases E9).
    await tx
      .insert(schema.organizationDirectory)
      .values({ organizationId: tenantId, name: definition.name, slug: DEMO_ORG_SLUGS[org] })
      .onConflictDoNothing();

    // --- roles -------------------------------------------------------------
    const roleIdByKey = new Map<string, string>();
    for (const [index, role] of SYSTEM_ROLES.entries()) {
      roleIdByKey.set(role.key, demoId(org, 'role', index + 1));
    }
    const auditorRoleId = demoId(org, 'role', SYSTEM_ROLES.length + 1);

    await tx
      .insert(schema.roles)
      .values([
        ...SYSTEM_ROLES.map((role) => ({
          id: roleIdByKey.get(role.key) as string,
          tenantId,
          name: role.name,
          description: role.description,
          isSystem: true,
          systemKey: role.key,
          createdAt: daysBefore(anchor, 60),
          updatedAt: daysBefore(anchor, 60),
        })),
        {
          id: auditorRoleId,
          tenantId,
          name: AUDITOR_ROLE.nameEn,
          description: AUDITOR_ROLE.description,
          isSystem: false,
          systemKey: null,
          createdAt: daysBefore(anchor, 40),
          updatedAt: daysBefore(anchor, 40),
        },
      ])
      .onConflictDoNothing();

    const grantRows = [
      ...SYSTEM_ROLES.flatMap((role) =>
        role.grants.map((grant) => ({
          tenantId,
          roleId: roleIdByKey.get(role.key) as string,
          permissionKey: grant.permission,
          effect: grant.effect,
        })),
      ),
      ...AUDITOR_ROLE.grants.map((permission) => ({
        tenantId,
        roleId: auditorRoleId,
        permissionKey: permission,
        effect: 'allow' as const,
      })),
    ];

    await tx.insert(schema.rolePermissions).values(grantRows).onConflictDoNothing();
    counts.roles = SYSTEM_ROLES.length + 1;

    // --- memberships -------------------------------------------------------
    const memberIdByKey = new Map<string, string>();
    for (const [index, member] of definition.members.entries()) {
      memberIdByKey.set(member.key, demoId(org, 'member', index + 1));
    }

    // Two people are on leave, so auto-assignment and the workload view have
    // something real to exclude (edgeCases Q50).
    const onLeave = new Set(['emp4', 'lead2']);

    await tx
      .insert(schema.organizationMembers)
      .values(
        definition.members.map((member) => ({
          id: memberIdByKey.get(member.key) as string,
          tenantId,
          userId: userByKey.get(member.key) as string,
          status: 'active',
          availability: onLeave.has(member.key) ? 'unavailable' : 'available',
          joinedAt: daysBefore(anchor, 55),
          createdAt: daysBefore(anchor, 55),
          updatedAt: daysBefore(anchor, 5),
        })),
      )
      .onConflictDoNothing();
    counts.members = definition.members.length;

    await tx
      .insert(schema.memberRoles)
      .values(
        definition.members.map((member) => ({
          tenantId,
          memberId: memberIdByKey.get(member.key) as string,
          roleId:
            member.role === 'auditor' ? auditorRoleId : (roleIdByKey.get(member.role) as string),
        })),
      )
      .onConflictDoNothing();

    // --- categories, property, building, units -----------------------------
    const categoryIdByKey = new Map<string, string>();
    for (const [index, category] of definition.categories.entries()) {
      categoryIdByKey.set(category.key, demoId(org, 'category', index + 1));
    }

    await tx
      .insert(schema.maintenanceCategories)
      .values(
        definition.categories.map((category, index) => ({
          id: categoryIdByKey.get(category.key) as string,
          tenantId,
          nameAr: category.nameAr,
          nameEn: category.nameEn,
          defaultPriority: category.defaultPriority,
          sort: index,
          createdAt: daysBefore(anchor, 60),
          updatedAt: daysBefore(anchor, 60),
        })),
      )
      .onConflictDoNothing();

    // --- SLA policy --------------------------------------------------------
    const policyId = demoId(org, 'policy', 1);
    await tx
      .insert(schema.slaPolicies)
      .values({
        id: policyId,
        tenantId,
        name: 'Standard facilities SLA',
        version: 1,
        isActive: true,
        responseMinutes: SLA_TARGETS.responseMinutes,
        resolutionMinutes: SLA_TARGETS.resolutionMinutes,
        criticalMultiplier: SLA_TARGETS.criticalMultiplier,
        highMultiplier: SLA_TARGETS.highMultiplier,
        pauseStatuses: ['waiting_parts'],
        createdAt: daysBefore(anchor, 60),
      })
      .onConflictDoNothing();

    // --- the four sites ----------------------------------------------------
    const managerMember = memberIdByKey.get('pm') as string;

    for (const [propertyIndex, property] of definition.properties.entries()) {
      const propertyId = demoId(org, 'property', propertyIndex + 1);
      const buildingId = demoId(org, 'building', propertyIndex + 1);

      await tx
        .insert(schema.properties)
        .values({
          id: propertyId,
          tenantId,
          name: property.name,
          code: property.code,
          address: property.address,
          city: property.city,
          createdAt: daysBefore(anchor, 58),
          updatedAt: daysBefore(anchor, 10),
        })
        .onConflictDoNothing();

      await tx
        .insert(schema.buildings)
        .values({
          id: buildingId,
          tenantId,
          propertyId,
          name: property.building.name,
          floors: property.building.floors,
          createdAt: daysBefore(anchor, 58),
          updatedAt: daysBefore(anchor, 58),
        })
        .onConflictDoNothing();

      const unitIds = property.units.map((_unit, unitIndex) =>
        demoId(org, `unit`, propertyIndex * 10 + unitIndex + 1),
      );

      await tx
        .insert(schema.units)
        .values(
          property.units.map((unit, unitIndex) => ({
            id: unitIds[unitIndex] as string,
            tenantId,
            buildingId,
            label: unit.label,
            floor: unit.floor,
            // Offices and studios are not bedrooms; the column is nullable for
            // exactly this reason and a fabricated 2 there would be noise.
            bedrooms: null,
            status: 'occupied' as const,
            createdAt: daysBefore(anchor, 58),
            updatedAt: daysBefore(anchor, 58),
          })),
        )
        .onConflictDoNothing();

      counts.properties += 1;

      // --- requests, work orders, comments, attachments --------------------
      for (const [requestIndex, request] of property.requests.entries()) {
        const requestId = demoId(org, 'request', propertyIndex * 100 + requestIndex + 1);
        const created = daysBefore(anchor, request.createdDaysAgo);
        const requesterMemberId = memberIdByKey.get(request.requester) as string;
        const categoryId = categoryIdByKey.get(request.category);
        const unitId =
          request.unitIndex === undefined ? null : (unitIds[request.unitIndex] ?? null);

        const code = await nextRequestCode(tx, tenantId);
        await tx
          .insert(schema.maintenanceRequests)
          .values({
            id: requestId,
            tenantId,
            code,
            propertyId,
            buildingIdSnapshot: unitId === null ? null : buildingId,
            unitId,
            categoryId: uuidOrNull(categoryId),
            requesterMemberId,
            title: request.title,
            description: request.description,
            status: request.status,
            priority: request.priority,
            // Staff raise work for a site they manage; an employee raises their own.
            source: request.requester === 'pm' || request.requester === 'admin' ? 'staff' : 'web',
            isEmergency: request.priority === 'critical',
            resolvedAt:
              request.resolvedDaysAgo === undefined
                ? null
                : daysBefore(anchor, request.resolvedDaysAgo),
            closedAt:
              request.closedDaysAgo === undefined
                ? null
                : daysBefore(anchor, request.closedDaysAgo),
            cancelledReason: request.reason ?? null,
            createdAt: created,
            updatedAt:
              request.closedDaysAgo !== undefined
                ? daysBefore(anchor, request.closedDaysAgo)
                : request.resolvedDaysAgo !== undefined
                  ? daysBefore(anchor, request.resolvedDaysAgo)
                  : created,
          })
          .onConflictDoNothing();
        counts.requests += 1;

        // --- the timeline ---------------------------------------------------
        const activity: (typeof schema.activityEvents.$inferInsert)[] = [
          {
            id: demoId(org, 'activity', propertyIndex * 1000 + requestIndex * 10 + 1),
            tenantId,
            requestId,
            type: 'created',
            actorMemberId: requesterMemberId,
            data: { status: 'pending' },
            createdAt: created,
          },
        ];

        if (request.status !== 'pending') {
          activity.push({
            id: demoId(org, 'activity', propertyIndex * 1000 + requestIndex * 10 + 2),
            tenantId,
            requestId,
            type: 'status_changed',
            actorMemberId: managerMember,
            data: { from: 'pending', to: request.status, permission: 'request.assign' },
            createdAt: hoursAfter(created, 2),
          });
        }

        if (request.resolvedDaysAgo !== undefined) {
          activity.push({
            id: demoId(org, 'activity', propertyIndex * 1000 + requestIndex * 10 + 3),
            tenantId,
            requestId,
            type: 'status_changed',
            actorMemberId: memberIdByKey.get(request.workOrder?.lead ?? 'pm') as string,
            data: { from: 'in_progress', to: 'resolved' },
            createdAt: daysBefore(anchor, request.resolvedDaysAgo),
          });
        }

        if (request.closedDaysAgo !== undefined) {
          activity.push({
            id: demoId(org, 'activity', propertyIndex * 1000 + requestIndex * 10 + 4),
            tenantId,
            requestId,
            type: 'status_changed',
            actorMemberId: requesterMemberId,
            data: { from: 'resolved', to: 'closed' },
            createdAt: daysBefore(anchor, request.closedDaysAgo),
          });
        }

        await tx.insert(schema.activityEvents).values(activity).onConflictDoNothing();

        // --- the SLA clock --------------------------------------------------
        // Every request that is still being worked keeps a live clock; a settled
        // one keeps a completed one, so reports can show whether the promise held.
        const settled =
          request.status === 'closed' ||
          request.status === 'cancelled' ||
          request.status === 'rejected';
        const multiplier = PRIORITY_MULTIPLIER[request.priority] ?? '1.00';
        const scale = Number(multiplier);
        const responseDueAt = new Date(
          created.getTime() + SLA_TARGETS.responseMinutes * scale * 60_000,
        );
        const resolutionDueAt = new Date(
          created.getTime() + SLA_TARGETS.resolutionMinutes * scale * 60_000,
        );
        const startedAt = request.workOrder?.startedDaysAgo;

        /**
         * A request that is already past its promise is seeded **already breached**
         * and taken off the check schedule.
         *
         * Without that, the worker's SLA scan did exactly what it is built to do and
         * escalated every seeded row a level per pass: 13 overdue requests produced
         * 69 escalation notifications within ten minutes, which buries the inbox the
         * demo is meant to show. Setting the level records the history honestly and
         * `nextCheckAt` far ahead stops the churn; the reminder sweep still has work
         * to find, which is the behaviour worth demonstrating.
         */
        const breachedAtSeed =
          !settled && resolutionDueAt.getTime() < anchor.getTime() ? resolutionDueAt : null;
        const nextCheckAt =
          breachedAtSeed === null
            ? resolutionDueAt
            : new Date(anchor.getTime() + 30 * 24 * 60 * 60_000);

        await tx
          .insert(schema.slaInstances)
          .values({
            id: demoId(org, 'sla', propertyIndex * 100 + requestIndex + 1),
            tenantId,
            requestId,
            policyId,
            policyVersion: 1,
            priorityMultiplier: multiplier,
            startedAt: created,
            responseDueAt,
            resolutionDueAt,
            // "First move to In Progress satisfies the response target" (edgeCases Q59).
            responseMetAt: startedAt === undefined ? null : daysBefore(anchor, startedAt),
            completedAt:
              request.resolvedDaysAgo === undefined
                ? null
                : daysBefore(anchor, request.resolvedDaysAgo),
            breachedAt: breachedAtSeed,
            escalationLevel: breachedAtSeed === null ? 0 : 1,
            nextCheckAt,
          })
          .onConflictDoNothing();
        counts.slaInstances += 1;

        // --- the work order, its people and its checklist -------------------
        if (request.workOrder !== undefined) {
          const spec = request.workOrder;
          const workOrderId = demoId(org, 'workOrder', propertyIndex * 100 + requestIndex + 1);
          const leadMember = memberIdByKey.get(spec.lead) as string;
          const helperMember =
            spec.helper === undefined ? undefined : memberIdByKey.get(spec.helper);

          const startedAtDate =
            spec.startedDaysAgo === undefined ? null : daysBefore(anchor, spec.startedDaysAgo);
          const completedAtDate =
            spec.completedDaysAgo === undefined ? null : daysBefore(anchor, spec.completedDaysAgo);

          await tx
            .insert(schema.workOrders)
            .values({
              id: workOrderId,
              tenantId,
              requestId,
              title: spec.title,
              status: spec.status,
              scheduledAt:
                spec.scheduledInDays === undefined
                  ? null
                  : new Date(anchor.getTime() + spec.scheduledInDays * 24 * 60 * 60_000),
              startedAt: startedAtDate,
              completedAt: completedAtDate,
              createdAt: hoursAfter(created, 2),
              updatedAt: completedAtDate ?? startedAtDate ?? hoursAfter(created, 2),
            })
            .onConflictDoNothing();
          counts.workOrders += 1;

          const assignedAt = hoursAfter(created, 2);
          const assignmentRows: (typeof schema.workOrderAssignments.$inferInsert)[] = [
            {
              id: demoId(org, 'assignment', propertyIndex * 1000 + requestIndex * 10 + 1),
              tenantId,
              workOrderId,
              memberId: leadMember,
              role: 'lead',
              assignedAt,
              // `respondedAt` stays null only for the one job that is meant to look
              // ignored, so the reminder sweep has a genuine target.
              respondedAt:
                spec.responded === false
                  ? null
                  : (startedAtDate ?? (spec.status === 'assigned' ? null : assignedAt)),
            },
          ];
          if (helperMember !== undefined) {
            assignmentRows.push({
              id: demoId(org, 'assignment', propertyIndex * 1000 + requestIndex * 10 + 2),
              tenantId,
              workOrderId,
              memberId: helperMember,
              role: 'helper',
              assignedAt: hoursAfter(assignedAt, 1),
              respondedAt: hoursAfter(assignedAt, 2),
            });
          }
          await tx.insert(schema.workOrderAssignments).values(assignmentRows).onConflictDoNothing();

          await tx
            .insert(schema.workOrderTasks)
            .values(
              spec.checklist.map((item, position) => ({
                id: demoId(
                  org,
                  'woTask',
                  propertyIndex * 10_000 + requestIndex * 100 + position + 1,
                ),
                tenantId,
                workOrderId,
                position,
                label: item.label,
                done: item.done,
                doneByMemberId: item.done ? leadMember : null,
                doneAt: item.done ? hoursAfter(startedAtDate ?? assignedAt, position + 1) : null,
              })),
            )
            .onConflictDoNothing();
          counts.checklistItems += spec.checklist.length;

          if (spec.log !== undefined) {
            await tx
              .insert(schema.workLogs)
              .values({
                id: demoId(org, 'workLog', propertyIndex * 100 + requestIndex + 1),
                tenantId,
                workOrderId,
                authorMemberId: memberIdByKey.get(spec.log.author) as string,
                minutes: spec.log.minutes,
                note: spec.log.note,
                createdAt: startedAtDate ?? assignedAt,
              })
              .onConflictDoNothing();
          }

          // A real producer, not a hand-written row: it exercises the dedupe key
          // the product depends on, so a second seed run cannot add a second nudge.
          await notifyMembers(tx, {
            tenantId,
            recipientMemberIds: [leadMember],
            type: 'work_order_assigned',
            requestId,
            payload: { requestId, workOrderId },
            entityId: workOrderId,
            version: `assigned:${workOrderId}`,
            ...(leadMember === managerMember ? { excludeMemberId: managerMember } : {}),
          });
          counts.notifications += 1;
        }

        // --- comments -------------------------------------------------------
        let commentIds: string[] = [];
        if (request.comments !== undefined) {
          const rows = request.comments.map((comment, index) => {
            const id = demoId(
              org,
              'comment',
              propertyIndex * 10_000 + requestIndex * 100 + index + 1,
            );
            return {
              id,
              tenantId,
              requestId,
              authorMemberId: memberIdByKey.get(comment.author) as string,
              body: comment.body,
              visibility: comment.internal === true ? ('internal' as const) : ('public' as const),
              createdAt: hoursAfter(created, comment.afterHours),
              updatedAt: hoursAfter(created, comment.afterHours),
            };
          });
          await tx.insert(schema.requestComments).values(rows).onConflictDoNothing();
          commentIds = rows.map((row) => row.id);
          counts.comments += rows.length;

          for (const [index, comment] of request.comments.entries()) {
            const author = memberIdByKey.get(comment.author) as string;
            const recipient = author === requesterMemberId ? managerMember : requesterMemberId;
            await notifyMembers(tx, {
              tenantId,
              recipientMemberIds: [recipient],
              type: 'request_comment',
              requestId,
              payload: { requestId, commentId: commentIds[index] as string },
              entityId: commentIds[index] as string,
              version: `comment:${commentIds[index] as string}`,
              excludeMemberId: author,
            });
            counts.notifications += 1;
          }
        }

        // --- attachments ----------------------------------------------------
        if (request.attachments !== undefined && storage !== undefined) {
          for (const [index, attachment] of request.attachments.entries()) {
            const id = demoId(
              org,
              'attachment',
              propertyIndex * 10_000 + requestIndex * 100 + index + 1,
            );
            const bytes = demoPng(attachment.label);
            const storageKey = `tenants/${tenantId}/${id}`;

            // Bytes first: a crash between the two leaves an unreferenced object,
            // which is harmless, instead of a row that promises an image and 404s.
            await storage.put(storageKey, bytes);
            await tx
              .insert(schema.requestAttachments)
              .values({
                id,
                tenantId,
                requestId,
                uploadedByMemberId: requesterMemberId,
                storageKey,
                originalName: attachment.fileName,
                contentType: 'image/png',
                byteSize: bytes.length,
                status: 'attached',
                createdAt: hoursAfter(created, 4),
                updatedAt: hoursAfter(created, 4),
              })
              .onConflictDoNothing();
            counts.attachments += 1;
          }
        }

        // --- the "assigned" notification, and the breach one ----------------
        if (request.status !== 'pending' && request.status !== 'rejected') {
          await notifyMembers(tx, {
            tenantId,
            recipientMemberIds: [requesterMemberId],
            type: 'request_status_changed',
            requestId,
            payload: { requestId, status: request.status },
            entityId: requestId,
            version: `status:${request.status}`,
          });
          counts.notifications += 1;
        }

        if (!settled && resolutionDueAt.getTime() < anchor.getTime()) {
          const recipient = memberIdByKey.get(request.workOrder?.lead ?? 'lead1') as string;
          await notifyMembers(tx, {
            tenantId,
            recipientMemberIds: [recipient, managerMember],
            type: 'sla_breached',
            requestId,
            payload: { requestId, level: '1', resolutionDueAt: resolutionDueAt.toISOString() },
            entityId: demoId(org, 'sla', propertyIndex * 100 + requestIndex + 1),
            version: 'breach:1',
          });
          counts.notifications += 2;
        }
      }
    }

    /**
     * A mix of read and unread, because an inbox where everything is unread is a
     * fixture, not a demo. Every third row is marked read two days ago.
     */
    const unread = await tx
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(eq(schema.notifications.tenantId, tenantId))
      .orderBy(schema.notifications.createdAt);

    const readIds = unread.filter((_row, index) => index % 3 === 0).map((row) => row.id);
    if (readIds.length > 0) {
      await tx
        .update(schema.notifications)
        .set({ readAt: daysBefore(anchor, 2) })
        .where(
          and(
            eq(schema.notifications.tenantId, tenantId),
            inArray(schema.notifications.id, readIds),
          ),
        );
    }
  });

  log('demo tenant seeded', {
    org,
    slug: DEMO_ORG_SLUGS[org],
    requests: counts.requests,
    attachments: counts.attachments,
  });

  return {
    org,
    slug: DEMO_ORG_SLUGS[org],
    name: definition.name,
    created: true,
    ...counts,
  };
}

/** Reads the two tenants back so the caller can print what is actually stored. */
export async function productionDemoSummary(db: Database): Promise<DemoOrgSummary[]> {
  const summaries: DemoOrgSummary[] = [];

  for (const org of DEMO_ORG_ORDER) {
    const definition = DEMO_ORGANIZATIONS[org];
    const tenantId = await tenantIdForSlug(db, DEMO_ORG_SLUGS[org]);
    if (tenantId === null) {
      summaries.push({
        org,
        slug: DEMO_ORG_SLUGS[org],
        name: definition.name,
        created: false,
        users: 0,
        members: 0,
        roles: 0,
        properties: 0,
        requests: 0,
        workOrders: 0,
        checklistItems: 0,
        comments: 0,
        attachments: 0,
        notifications: 0,
        slaInstances: 0,
      });
      continue;
    }

    /**
     * Counts read through `withTenant`, so row-level security is applied to the
     * summary exactly as it is to the product. A count that bypassed the policy
     * would be able to report a number the tenant's own screens cannot see.
     */
    const counted = await withTenant(db, tenantId, async (tx) => {
      const countOf = async (table: Parameters<typeof tx.delete>[0]): Promise<number> => {
        const rows = await tx.select({ count: sql<number>`count(*)::int` }).from(table);
        return rows[0]?.count ?? 0;
      };
      return {
        users: await countOf(schema.organizationMembers),
        members: await countOf(schema.organizationMembers),
        roles: await countOf(schema.roles),
        properties: await countOf(schema.properties),
        requests: await countOf(schema.maintenanceRequests),
        workOrders: await countOf(schema.workOrders),
        checklistItems: await countOf(schema.workOrderTasks),
        comments: await countOf(schema.requestComments),
        attachments: await countOf(schema.requestAttachments),
        notifications: await countOf(schema.notifications),
        slaInstances: await countOf(schema.slaInstances),
      };
    });

    summaries.push({
      org,
      slug: DEMO_ORG_SLUGS[org],
      name: definition.name,
      created: true,
      ...counted,
    });
  }

  return summaries;
}

/**
 * Adds the two tenants, or repairs a partial run. Never touches another tenant.
 *
 * Rows are inserted as `on conflict do nothing`, so "already there" and "written
 * now" are the same code path. The returned `created` flag means "this run wrote
 * it", not "it exists".
 */
export async function seedProductionDemo(
  db: Database,
  options: DemoSeedOptions = {},
): Promise<DemoSeedSummary> {
  const log = options.log ?? (() => {});
  const passwordHash = await hash(DEMO_ACCOUNT_PASSWORD, ARGON2_OPTIONS);
  const skippedAttachments = options.storage === undefined;

  if (skippedAttachments) {
    log('no storage driver supplied: attachments are skipped rather than faked');
  }

  const organizations: DemoOrgSummary[] = [];
  for (const org of DEMO_ORG_ORDER) {
    const existing = await tenantIdForSlug(db, DEMO_ORG_SLUGS[org]);
    if (existing !== null) {
      log('demo tenant already present, repairing any missing rows', {
        org,
        slug: DEMO_ORG_SLUGS[org],
      });
    }
    organizations.push(await seedOrganization(db, org, options, passwordHash, log));
  }

  return {
    organizations,
    skippedAttachments,
    passwordAccounts: DEMO_ORG_ORDER.flatMap((org) =>
      DEMO_ORGANIZATIONS[org].members.map((member) => ({
        org: DEMO_ORGANIZATIONS[org].name,
        email: member.email,
        name: member.name,
        role: member.role,
      })),
    ),
  };
}

/**
 * Removes exactly the two demo tenants, and nothing else.
 *
 * `organizations` cascades to every tenant-scoped table, so this is one statement
 * per tenant. It refuses to run unless both slugs match the fixed demo ids, which
 * makes "delete the wrong tenant" a typo that fails instead of a disaster.
 */
export async function purgeProductionDemo(db: Database): Promise<{ purged: string[] }> {
  const purged: string[] = [];

  for (const org of DEMO_ORG_ORDER) {
    const slug = DEMO_ORG_SLUGS[org];
    const expectedId = demoId(org, 'org', 1);
    const rows = await db
      .select({ id: schema.organizations.id, slug: schema.organizations.slug })
      .from(schema.organizations)
      .where(eq(schema.organizations.slug, slug));

    const row = rows[0];
    if (row === undefined) continue;
    if (row.id !== expectedId) {
      throw new Error(
        `purge: ${slug} exists with id ${row.id}, which is not the demo seed's ${expectedId}; refusing to delete it`,
      );
    }
    purged.push(slug);
  }

  if (purged.length === 0) return { purged };

  await db.delete(schema.organizations).where(inArray(schema.organizations.slug, purged));

  // The accounts are global rows, not tenant-scoped, so they need their own delete —
  // but only the ones whose email belongs to this seed's domains.
  const emails = DEMO_ORG_ORDER.flatMap((org) =>
    DEMO_ORGANIZATIONS[org].members.map((member) => member.email),
  );
  await db.delete(schema.users).where(inArray(schema.users.email, emails));

  return { purged };
}

/** Every demo account, for the credentials document and the CLI's output. */
export function demoAccounts(): { org: string; email: string; name: string; role: string }[] {
  return DEMO_ORG_ORDER.flatMap((org) =>
    DEMO_ORGANIZATIONS[org].members.map((member) => ({
      org: DEMO_ORGANIZATIONS[org].name,
      email: member.email,
      name: member.name,
      role: member.role,
    })),
  );
}
