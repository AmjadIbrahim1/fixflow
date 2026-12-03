/**
 * The permission model.
 *
 * Authorisation is *deny-wins*: a member accumulates the grants of every role
 * they hold, and any explicit `deny` removes the permission regardless of how
 * many roles allowed it. That asymmetry is deliberate. It lets an admin say
 * "Manager, but may not close requests" without inventing a role that mirrors
 * Manager minus one line, and it means a single compromised or over-broad role
 * cannot silently exceed the narrower intent of another.
 *
 * `deny` is not a revocation of `allow` at write time — both rows coexist in
 * `role_permissions`. Keeping them independent means removing the deny restores
 * the original grant with no bookkeeping.
 */

/** Every capability the product implements. Mirrors the `permissions` catalog. */
export const PERMISSIONS = [
  'request.create',
  'request.create_on_behalf',
  'request.assign',
  'request.close',
  'request.cancel',
  'request.view_all',
  'request.view_own',
  'workorder.update_status',
  'workorder.log',
  'member.manage',
  'role.manage',
  /**
   * Rename, re-slug, re-timezone, re-policy and delete the organization itself
   * (P10-T3). Separate from `member.manage` and `role.manage` because it is the
   * only permission that can make the workspace stop existing, and because a
   * tenant may well want an office manager who runs people without being able to
   * change the company's public handle.
   */
  'organization.manage',
  'property.manage',
  'asset.manage',
  'category.manage',
  'sla.manage',
  'vendor.manage',
  'quote.approve',
  /**
   * Preventive maintenance: create, reschedule, pause and delete recurring
   * schedules (P10-T5). Separate from `request.assign` because planning next
   * quarter's maintenance is a different job from dispatching today's.
   */
  'preventive.manage',
  'report.view',
  'invoice.manage',
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number];

export type PermissionEffect = 'allow' | 'deny';

export interface PermissionGrant {
  permission: PermissionKey;
  effect: PermissionEffect;
}

/**
 * The grants carried by one role, plus whether the role is currently disabled.
 *
 * A disabled role contributes nothing — not its allows, and not its denies
 * either. That is what "disabled" has to mean: an operator pulling the brake
 * during an incident should not have to reason about which permissions the role
 * still lists, and a disabled role must never *subtract* permissions its holder
 * gets elsewhere (edgeCases Q19).
 */
export interface RoleGrants {
  roleKey: string;
  disabled?: boolean;
  grants: readonly PermissionGrant[];
}

/**
 * Reduces the roles a member holds to the set of permissions they actually
 * have. Deny wins over allow; a disabled role is skipped entirely.
 */
export function evaluatePermissions(roles: readonly RoleGrants[]): ReadonlySet<PermissionKey> {
  const allowed = new Set<PermissionKey>();
  const denied = new Set<PermissionKey>();

  for (const role of roles) {
    if (role.disabled === true) continue;

    for (const grant of role.grants) {
      if (grant.effect === 'deny') {
        denied.add(grant.permission);
      } else {
        allowed.add(grant.permission);
      }
    }
  }

  for (const permission of denied) {
    allowed.delete(permission);
  }

  return allowed;
}

/**
 * Whether a member may perform an action.
 *
 * The set comes from `evaluatePermissions`; this exists so call sites read as a
 * question about authority rather than about a `Set`, and so the one place that
 * decides "may they" is the same one the tests exercise.
 */
export function can(permissions: ReadonlySet<PermissionKey>, permission: PermissionKey): boolean {
  return permissions.has(permission);
}

/**
 * The six roles every tenant starts with. They are created at registration, not
 * by migration (a migration cannot know a tenant id), and they are read-only
 * afterwards: `is_system` stops the API from renaming or deleting them, so
 * nobody can delete the role that administers their own workspace.
 *
 * Grants: `org_admin` holds everything. `resident` and `employee` hold exactly
 * what the core workflow needs — report an issue, see your own, cancel your own —
 * because a tenant that never opens the role editor must still be able to take a
 * maintenance request from a neighbour. Everything else (`manager`, `technician`,
 * `vendor`) starts empty on purpose: those roles' capabilities depend on the
 * work-order and vendor modules, and shipping guesses would be escalation-shaped
 * grants nobody reviewed (P3-T2).
 */
export interface SystemRoleDefinition {
  key: string;
  name: string;
  description: string;
  grants: readonly PermissionGrant[];
}

const ALL_AS_ALLOW: readonly PermissionGrant[] = PERMISSIONS.map((permission) => ({
  permission,
  effect: 'allow' as const,
}));

/** The minimum a requester needs to use the product at all. */
const REQUESTER_GRANTS: readonly PermissionGrant[] = [
  { permission: 'request.create', effect: 'allow' },
  { permission: 'request.view_own', effect: 'allow' },
  { permission: 'request.cancel', effect: 'allow' },
];

/**
 * What an operations manager needs to run the queue (P6-T3).
 *
 * The work-order module is where "assign, start, finish" first exists, so this is
 * the phase where the manager role stops being empty. Deliberately not every
 * grant: `member.manage`, `role.manage`, and the administrative permissions stay
 * with `org_admin`, because a manager who can rewrite the permission model is an
 * administrator with a different title.
 */
const MANAGER_GRANTS: readonly PermissionGrant[] = [
  { permission: 'request.view_all', effect: 'allow' },
  { permission: 'request.assign', effect: 'allow' },
  { permission: 'request.close', effect: 'allow' },
  { permission: 'workorder.update_status', effect: 'allow' },
  { permission: 'workorder.log', effect: 'allow' },
  { permission: 'report.view', effect: 'allow' },
  /**
   * Vendors and their prices (P10-T4).
   *
   * A manager already dispatches work; handing a job to an outside firm is the
   * same decision, and approving the price that comes back is the desk that owns
   * the maintenance budget (edgeCases Q89 — "manager approves"). Deliberately not
   * `role.manage` or `member.manage`: the operations manager runs the queue, not
   * the authority model.
   */
  { permission: 'vendor.manage', effect: 'allow' },
  { permission: 'quote.approve', effect: 'allow' },
  /**
   * Preventive planning (P10-T5). The operations manager is the person who knows
   * which riser needs servicing every quarter, so the schedule editor ships with
   * the same role that already owns dispatching.
   */
  { permission: 'preventive.manage', effect: 'allow' },
  /**
   * Billing (P11-T2). The manager already commits the tenant's money by
   * approving a quote; issuing the invoice that bills the same job and recording
   * the payment is the same desk, not a separate finance role. The database grant
   * is backfilled by migration 0039 for existing tenants.
   */
  { permission: 'invoice.manage', effect: 'allow' },
];

/**
 * What a technician needs to execute a work order (P6-T3).
 *
 * Only the two work-order capabilities: starting, pausing, completing, ticking a
 * checklist line, and recording time. Assigning work and triaging requests are
 * someone else's decisions, and a technician who can reassign their own queue is
 * a dispatcher.
 */
const TECHNICIAN_GRANTS: readonly PermissionGrant[] = [
  { permission: 'workorder.update_status', effect: 'allow' },
  { permission: 'workorder.log', effect: 'allow' },
  { permission: 'request.view_own', effect: 'allow' },
];

export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    key: 'org_admin',
    name: 'مدير المؤسسة',
    description: 'كل الصلاحيات، ويدير الأعضاء والأدوار.',
    grants: ALL_AS_ALLOW,
  },
  {
    key: 'manager',
    name: 'مدير',
    description: 'يدير الطلبات والتخصيص والتقارير.',
    grants: MANAGER_GRANTS,
  },
  {
    key: 'technician',
    name: 'فني',
    description: 'ينفّذ أوامر العمل ويحدّث حالتها.',
    grants: TECHNICIAN_GRANTS,
  },
  {
    key: 'employee',
    name: 'موظف',
    description: 'ينشئ الطلبات ويتابع طلباته.',
    grants: REQUESTER_GRANTS,
  },
  {
    key: 'resident',
    name: 'مقيم',
    description: 'ينشئ الطلبات في الوحدة التي يقيم فيها.',
    grants: REQUESTER_GRANTS,
  },
  {
    key: 'vendor',
    name: 'مورّد',
    description: 'يستلم أوامر العمل الخارجية ويقدّم عروض الأسعار.',
    grants: [],
  },
];

export type SystemRoleKey =
  'org_admin' | 'manager' | 'technician' | 'employee' | 'resident' | 'vendor';
