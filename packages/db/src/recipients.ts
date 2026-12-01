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

/**
 * The person behind a membership, for a job that must address them (P9-T3).
 *
 * Returns `null` when the membership is gone or the account has no address. An
 * export job uses this to decide whether to write a file at all: a link mailed to
 * a deleted member is noise, and an object written for nobody to download is a
 * copy of the tenant's data sitting in storage for no reason.
 *
 * The global `users` table is read without a tenant predicate, exactly as the
 * email helpers do — a person exists outside any one organization, and this
 * function is only ever called with a membership id the caller already proved
 * belongs to the tenant in the job payload.
 */
export interface MemberRecipient {
  email: string;
  locale: 'ar' | 'en';
}

export async function memberRecipient(
  tx: Transaction,
  tenantId: string,
  memberId: string,
): Promise<MemberRecipient | null> {
  const result = await tx.execute(sql`
    select u.email, u.locale
      from organization_members m
      join users u on u.id = m.user_id
     where m.tenant_id = ${tenantId}
       and m.id = ${memberId}
     limit 1
  `);

  const [row] = rowsOf<{ email: string; locale: string }>(result);
  if (row === undefined) return null;

  return { email: row.email, locale: row.locale === 'en' ? 'en' : 'ar' };
}
