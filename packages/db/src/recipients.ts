import { sql } from 'drizzle-orm';

import { rowsOf } from './rows.js';

import type { Transaction } from './tenant.js';
import type { PermissionKey } from '@fixflow/shared';

/**
 * Who should hear about something (P8-T6; extended by the notification producers).
 *
 * Two questions are asked often enough — and are subtle enough — to belong here
 * rather than in each producer:
 *
 *  - **Who holds a permission?** The answer has to match the evaluator the request
 *    boundary uses, which means deny wins: a member is a dispatcher when at least
 *    one role allows `request.assign` **and** none denies it (edge Q19). Writing
 *    that as `having` keeps the precedence in one place instead of leaving each
 *    caller to re-derive it from three joins.
 *  - **Who is already working this request?** The live assignees of its work
 *    orders, because a comment or a breach is their business and a tenant-wide
 *    broadcast is not.
 *
 * The functions return membership ids, never user ids: a notification is addressed
 * to a membership, and a user who belongs to another tenant must never be reachable
 * through a row in this one (the composite foreign key enforces the same rule again).
 */

/** Active members whose effective grants allow `permissionKey` (deny wins). */
export async function membersWithPermission(
  tx: Transaction,
  tenantId: string,
  permissionKey: PermissionKey,
): Promise<string[]> {
  const result = await tx.execute(sql`
    select m.id as member_id
      from organization_members m
      join member_roles mr
        on mr.member_id = m.id and mr.tenant_id = m.tenant_id
      join roles ro
        on ro.id = mr.role_id and ro.tenant_id = m.tenant_id and ro.is_disabled = false
      join role_permissions rp
        on rp.role_id = ro.id
       and rp.tenant_id = m.tenant_id
       and rp.permission_key = ${permissionKey}
     where m.tenant_id = ${tenantId}
       and m.status = 'active'
     group by m.id
    having bool_or(rp.effect = 'allow') and not bool_or(rp.effect = 'deny')
  `);

  return rowsOf<{ member_id: string }>(result).map((row) => row.member_id);
}

/** The members with a live assignment on any work order of this request. */
export async function workOrderAssigneeMemberIds(
  tx: Transaction,
  tenantId: string,
  requestId: string,
): Promise<string[]> {
  const result = await tx.execute(sql`
    select distinct a.member_id as member_id
      from work_order_assignments a
      join work_orders w
        on w.id = a.work_order_id and w.tenant_id = a.tenant_id
     where a.tenant_id = ${tenantId}
       and w.request_id = ${requestId}
       and a.unassigned_at is null
       and w.deleted_at is null
  `);

  return rowsOf<{ member_id: string }>(result).map((row) => row.member_id);
}
