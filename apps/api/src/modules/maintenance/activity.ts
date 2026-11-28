import {
  activityEvents,
  maintenanceRequests,
  organizationMembers,
  users,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { notFound } from '../../lib/tenant-rows.js';

import { isStaff } from './comments.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type { ActivityEvent, ActivityEventListResponse, FeedQuery } from '@fixflow/contracts';
import type { SQL } from 'drizzle-orm';

/**
 * The request timeline (P5-T5).
 *
 * Newest first, because the first question on opening a request is "what happened
 * last?" — and cursor-paginated on `(created_at, id)` so two events written in the
 * same millisecond still have a total, stable order.
 *
 * **Internal notes are filtered out for non-staff readers rather than redacted.**
 * The event that says an internal note was added is itself internal information: a
 * resident who sees "internal note added" learns that staff are discussing
 * something they are not being told, which is a different message from the one the
 * product intends. Staff see the event; residents see a timeline without it.
 */
export interface ActivityServiceOptions {
  db: Database;
}

export class ActivityService {
  private readonly db: Database;

  constructor(options: ActivityServiceOptions) {
    this.db = options.db;
  }

  async list(
    scope: TenantScope,
    requestId: string,
    query: FeedQuery,
  ): Promise<ActivityEventListResponse> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);

    const filters: SQL[] = [eq(activityEvents.requestId, requestId)];

    if (!isStaff(scope.permissions)) {
      // `coalesce(...) <> 'internal'` also keeps events whose payload has no
      // visibility at all — every non-comment event — in the resident's view.
      filters.push(sql`coalesce(${activityEvents.data}->>'visibility', 'public') <> 'internal'`);
    }
    if (cursor !== null) {
      filters.push(
        sql`(${activityEvents.createdAt}, ${activityEvents.id}) < (${new Date(cursor.t)}, ${cursor.i}::uuid)`,
      );
    }

    const rows = await withTenant(this.db, scope.tenantId, async (tx) => {
      await requireVisibleRequest(tx, scope, requestId);

      return tx
        .select({
          id: activityEvents.id,
          requestId: activityEvents.requestId,
          type: activityEvents.type,
          actorMemberId: activityEvents.actorMemberId,
          actorName: users.name,
          data: activityEvents.data,
          createdAt: activityEvents.createdAt,
        })
        .from(activityEvents)
        .leftJoin(
          organizationMembers,
          and(
            eq(organizationMembers.id, activityEvents.actorMemberId),
            eq(organizationMembers.tenantId, activityEvents.tenantId),
          ),
        )
        .leftJoin(users, eq(users.id, organizationMembers.userId))
        .where(and(eq(activityEvents.tenantId, scope.tenantId), ...filters))
        .orderBy(desc(activityEvents.createdAt), desc(activityEvents.id))
        .limit(limit + 1);
    });

    return paginate(rows, limit, (row): ActivityEvent => ({
      id: row.id,
      requestId: row.requestId,
      type: row.type,
      actorMemberId: row.actorMemberId,
      actorName: row.actorName ?? null,
      data: (row.data ?? {}) as Record<string, unknown>,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}

async function requireVisibleRequest(tx: Transaction, scope: TenantScope, requestId: string) {
  const [row] = await tx
    .select({
      id: maintenanceRequests.id,
      requesterMemberId: maintenanceRequests.requesterMemberId,
    })
    .from(maintenanceRequests)
    .where(
      and(
        eq(maintenanceRequests.tenantId, scope.tenantId),
        eq(maintenanceRequests.id, requestId),
        isNull(maintenanceRequests.deletedAt),
      ),
    );

  if (!row) throw notFound('الطلب غير موجود.');
  if (!isStaff(scope.permissions) && row.requesterMemberId !== scope.membershipId) {
    throw notFound('الطلب غير موجود.');
  }
  return row;
}
