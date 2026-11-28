import type { PermissionKey } from '@fixflow/shared';

/**
 * The caller's authority inside a tenant, as the guards established it.
 *
 * Passed to services rather than read from a request: a service is the layer a
 * future job or a second route calls, and a permission check that only exists in
 * the HTTP layer is a check that can be bypassed by the next caller.
 *
 * `tenantId` is the tenant this *request* is scoped to — resolved from the
 * membership row by `requireTenant`, never taken from the body or query string.
 */
export interface TenantScope {
  tenantId: string;
  membershipId: string;
  permissions: ReadonlySet<PermissionKey>;
}
