import {
  assets,
  buildings,
  invoiceLines,
  invoices,
  maintenanceCategories,
  maintenanceRequests,
  memberRoles,
  payments,
  workOrderAssignments,
  workOrderTasks,
  workLogs,
  workOrders,
  organizationMembers,
  organizations,
  properties,
  rolePermissions,
  roles,
  slaInstances,
  slaPolicies,
  unitMembers,
  units,
  users,
  preventiveRuns,
  preventiveSchedules,
  vendorQuotes,
  vendors,
  workOrderVendorAssignments,
  type Asset,
  type Building,
  type Invoice,
  type InvoiceLine,
  type MaintenanceCategory,
  type MaintenanceRequest,
  type Payment,
  type WorkLog,
  type WorkOrder,
  type WorkOrderAssignment,
  type WorkOrderTask,
  type MemberRole,
  type Organization,
  type OrganizationMember,
  type Property,
  type Role,
  type RolePermission,
  type SlaInstance,
  type SlaPolicy,
  type Unit,
  type UnitMember,
  type User,
  type Vendor,
  type VendorQuote,
  type WorkOrderVendorAssignment,
  type PreventiveRun,
  type PreventiveSchedule,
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

export async function createProperty(
  db: Database,
  values: Pick<Property, 'tenantId'> & Partial<Property>,
): Promise<Property> {
  const n = nextSequence();
  const [row] = await db
    .insert(properties)
    .values({ name: `Property ${n}`, code: `P-${n}`, ...values })
    .returning();
  if (!row) throw new Error('createProperty: insert returned no row');
  return row;
}

export async function createBuilding(
  db: Database,
  values: Pick<Building, 'tenantId' | 'propertyId'> & Partial<Building>,
): Promise<Building> {
  const n = nextSequence();
  const [row] = await db
    .insert(buildings)
    .values({ name: `Building ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createBuilding: insert returned no row');
  return row;
}

export async function createUnit(
  db: Database,
  values: Pick<Unit, 'tenantId' | 'buildingId'> & Partial<Unit>,
): Promise<Unit> {
  const n = nextSequence();
  const [row] = await db
    .insert(units)
    .values({ label: `Unit ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createUnit: insert returned no row');
  return row;
}

export async function createUnitMember(
  db: Database,
  values: Pick<UnitMember, 'tenantId' | 'unitId' | 'memberId'> & Partial<UnitMember>,
): Promise<UnitMember> {
  const [row] = await db.insert(unitMembers).values(values).returning();
  if (!row) throw new Error('createUnitMember: insert returned no row');
  return row;
}

export async function createAsset(
  db: Database,
  values: Pick<Asset, 'tenantId' | 'propertyId'> & Partial<Asset>,
): Promise<Asset> {
  const n = nextSequence();
  const [row] = await db
    .insert(assets)
    .values({ category: 'HVAC', name: `Asset ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createAsset: insert returned no row');
  return row;
}

export async function createCategory(
  db: Database,
  values: Pick<MaintenanceCategory, 'tenantId'> & Partial<MaintenanceCategory>,
): Promise<MaintenanceCategory> {
  const n = nextSequence();
  const [row] = await db
    .insert(maintenanceCategories)
    .values({ nameAr: `تصنيف ${n}`, nameEn: `Category ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createCategory: insert returned no row');
  return row;
}

export async function createRequest(
  db: Database,
  values: Pick<MaintenanceRequest, 'tenantId' | 'propertyId' | 'requesterMemberId'> &
    Partial<MaintenanceRequest>,
): Promise<MaintenanceRequest> {
  const n = nextSequence();
  const [row] = await db
    .insert(maintenanceRequests)
    .values({
      code: `REQ-${String(n).padStart(6, '0')}`,
      title: `Request ${n}`,
      description: 'Something in the unit is broken.',
      ...values,
    })
    .returning();
  if (!row) throw new Error('createRequest: insert returned no row');
  return row;
}

export async function createWorkOrder(
  db: Database,
  values: Pick<WorkOrder, 'tenantId' | 'requestId'> & Partial<WorkOrder>,
): Promise<WorkOrder> {
  const n = nextSequence();
  const [row] = await db
    .insert(workOrders)
    .values({ title: `Work order ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createWorkOrder: insert returned no row');
  return row;
}

export async function createWorkOrderAssignment(
  db: Database,
  values: Pick<WorkOrderAssignment, 'tenantId' | 'workOrderId' | 'memberId'> &
    Partial<WorkOrderAssignment>,
): Promise<WorkOrderAssignment> {
  const [row] = await db.insert(workOrderAssignments).values(values).returning();
  if (!row) throw new Error('createWorkOrderAssignment: insert returned no row');
  return row;
}

export async function createWorkOrderTask(
  db: Database,
  values: Pick<WorkOrderTask, 'tenantId' | 'workOrderId' | 'position'> & Partial<WorkOrderTask>,
): Promise<WorkOrderTask> {
  const n = nextSequence();
  const [row] = await db
    .insert(workOrderTasks)
    .values({ label: `Task ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createWorkOrderTask: insert returned no row');
  return row;
}

export async function createWorkLog(
  db: Database,
  values: Pick<WorkLog, 'tenantId' | 'workOrderId' | 'authorMemberId' | 'minutes'>,
): Promise<WorkLog> {
  const [row] = await db.insert(workLogs).values(values).returning();
  if (!row) throw new Error('createWorkLog: insert returned no row');
  return row;
}

export async function createVendor(
  db: Database,
  values: Pick<Vendor, 'tenantId'> & Partial<Vendor>,
): Promise<Vendor> {
  const n = nextSequence();
  const [row] = await db
    .insert(vendors)
    .values({ name: `Vendor ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createVendor: insert returned no row');
  return row;
}

export async function createWorkOrderVendorAssignment(
  db: Database,
  values: Pick<WorkOrderVendorAssignment, 'tenantId' | 'workOrderId' | 'vendorId'> &
    Partial<WorkOrderVendorAssignment>,
): Promise<WorkOrderVendorAssignment> {
  const [row] = await db.insert(workOrderVendorAssignments).values(values).returning();
  if (!row) throw new Error('createWorkOrderVendorAssignment: insert returned no row');
  return row;
}

export async function createVendorQuote(
  db: Database,
  values: Pick<VendorQuote, 'tenantId' | 'workOrderId' | 'vendorId' | 'amount'> &
    Partial<VendorQuote>,
): Promise<VendorQuote> {
  const [row] = await db.insert(vendorQuotes).values(values).returning();
  if (!row) throw new Error('createVendorQuote: insert returned no row');
  return row;
}

export async function createPreventiveSchedule(
  db: Database,
  values: Pick<
    PreventiveSchedule,
    'tenantId' | 'propertyId' | 'createdByMemberId' | 'intervalDays'
  > &
    Partial<PreventiveSchedule>,
): Promise<PreventiveSchedule> {
  const n = nextSequence();
  const [row] = await db
    .insert(preventiveSchedules)
    .values({
      title: `Quarterly service ${n}`,
      description: 'Service the riser and check the valves.',
      nextRunAt: new Date(),
      ...values,
    })
    .returning();
  if (!row) throw new Error('createPreventiveSchedule: insert returned no row');
  return row;
}

export async function createPreventiveRun(
  db: Database,
  values: Pick<PreventiveRun, 'tenantId' | 'scheduleId' | 'requestId' | 'workOrderId'> &
    Partial<PreventiveRun>,
): Promise<PreventiveRun> {
  const [row] = await db
    .insert(preventiveRuns)
    .values({ cycleDueAt: new Date(), ...values })
    .returning();
  if (!row) throw new Error('createPreventiveRun: insert returned no row');
  return row;
}

/**
 * A policy with a valid response/resolution pair by default (60 / 240 minutes).
 *
 * The version is left to the caller: a version chain is exactly what the SLA suite
 * is about, so defaulting it would hide the value under test.
 */
export async function createSlaPolicy(
  db: Database,
  values: Pick<SlaPolicy, 'tenantId'> & Partial<SlaPolicy>,
): Promise<SlaPolicy> {
  const n = nextSequence();
  const [row] = await db
    .insert(slaPolicies)
    .values({
      name: `Policy ${n}`,
      responseMinutes: 60,
      resolutionMinutes: 240,
      ...values,
    })
    .returning();
  if (!row) throw new Error('createSlaPolicy: insert returned no row');
  return row;
}

/**
 * An instance with both targets in the future, so a factory-made row is open.
 *
 * `next_check_at` follows `resolution_due_at` unless overridden — the scanner reads
 * that column, and a factory that left it at `now()` would make every instance look
 * due.
 */
export async function createSlaInstance(
  db: Database,
  values: Pick<SlaInstance, 'tenantId' | 'requestId' | 'policyId'> & Partial<SlaInstance>,
): Promise<SlaInstance> {
  const startedAt = values.startedAt ?? new Date();
  const responseDueAt = values.responseDueAt ?? new Date(startedAt.getTime() + 60 * 60_000);
  const resolutionDueAt = values.resolutionDueAt ?? new Date(startedAt.getTime() + 240 * 60_000);

  const [row] = await db
    .insert(slaInstances)
    .values({
      policyVersion: 1,
      responseDueAt,
      resolutionDueAt,
      nextCheckAt: resolutionDueAt,
      ...values,
      startedAt,
    })
    .returning();
  if (!row) throw new Error('createSlaInstance: insert returned no row');
  return row;
}

export async function createInvoice(
  db: Database,
  values: Pick<Invoice, 'tenantId' | 'workOrderId' | 'createdByMemberId'> & Partial<Invoice>,
): Promise<Invoice> {
  const n = nextSequence();
  const status = values.status ?? 'draft';
  const needsSnapshot = ['issued', 'partially_paid', 'paid'].includes(status);
  const [row] = await db
    .insert(invoices)
    .values({
      invoiceNumber: `INV-${String(n).padStart(6, '0')}`,
      ...(needsSnapshot
        ? {
            issuedPdfKey: `invoices/test/${String(n)}.pdf`,
            issuedPdfHash: 'a'.repeat(64),
            issuedPdfByteSize: 1,
            issuedPdfCreatedAt: new Date(),
          }
        : {}),
      ...values,
    })
    .returning();
  if (!row) throw new Error('createInvoice: insert returned no row');
  return row;
}

export async function createInvoiceLine(
  db: Database,
  values: Pick<InvoiceLine, 'tenantId' | 'invoiceId' | 'amount'> & Partial<InvoiceLine>,
): Promise<InvoiceLine> {
  const n = nextSequence();
  const [row] = await db
    .insert(invoiceLines)
    .values({ description: `Invoice line ${n}`, ...values })
    .returning();
  if (!row) throw new Error('createInvoiceLine: insert returned no row');
  return row;
}

export async function createPayment(
  db: Database,
  values: Pick<Payment, 'tenantId' | 'invoiceId' | 'amount' | 'recordedByMemberId'> &
    Partial<Payment>,
): Promise<Payment> {
  const [row] = await db
    .insert(payments)
    .values({ method: 'cash', ...values })
    .returning();
  if (!row) throw new Error('createPayment: insert returned no row');
  return row;
}

/**
 * Asserts that a database operation fails with a specific PostgreSQL error code * (`23505` unique violation, `23503` FK violation, `23514` check violation,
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
