import {
  activityEvents,
  maintenanceRequests,
  organizationMembers,
  requestComments,
  users,
  withTenant,
  type Database,
  type Transaction,
} from '@fixflow/db';
import { AppError, type PermissionKey } from '@fixflow/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { notFound } from '../../lib/tenant-rows.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  AddCommentRequest,
  FeedQuery,
  RequestComment,
  RequestCommentListResponse,
} from '@fixflow/contracts';
import type { SQL } from 'drizzle-orm';

/**
 * Comments on a request (P5-T5).
 *
 * Two audiences, one thread: a **public** comment is what the requester sees, and
 * an **internal** one is staff working the problem (edgeCases Q24). The visibility
 * is per comment, not per author, because the same manager writes both.
 *
 * The filter is applied in the query, not after it: a resident's request for the
 * comments never selects an internal row, so no amount of client-side cleverness —
 * and no bug in a template — can reveal one.
 */
export interface CommentServiceOptions {
  db: Database;
}

export class CommentService {
  private readonly db: Database;

  constructor(options: CommentServiceOptions) {
    this.db = options.db;
  }

  async list(
    scope: TenantScope,
    requestId: string,
    query: FeedQuery,
  ): Promise<RequestCommentListResponse> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    const seesInternal = isStaff(scope.permissions);

    const filters: SQL[] = [
      eq(requestComments.requestId, requestId),
      isNull(requestComments.deletedAt),
    ];
    if (!seesInternal) filters.push(eq(requestComments.visibility, 'public'));
    if (cursor !== null) {
      filters.push(
        sql`(${requestComments.createdAt}, ${requestComments.id}) < (${new Date(cursor.t)}, ${cursor.i}::uuid)`,
      );
    }

    const rows = await withTenant(this.db, scope.tenantId, async (tx) => {
      await requireVisibleRequest(tx, scope, requestId);

      return tx
        .select({
          id: requestComments.id,
          requestId: requestComments.requestId,
          authorMemberId: requestComments.authorMemberId,
          authorName: users.name,
          body: requestComments.body,
          visibility: requestComments.visibility,
          createdAt: requestComments.createdAt,
        })
        .from(requestComments)
        .innerJoin(
          organizationMembers,
          and(
            eq(organizationMembers.id, requestComments.authorMemberId),
            eq(organizationMembers.tenantId, requestComments.tenantId),
          ),
        )
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(and(eq(requestComments.tenantId, scope.tenantId), ...filters))
        .orderBy(desc(requestComments.createdAt), desc(requestComments.id))
        .limit(limit + 1);
    });

    return paginate(rows, limit, (row) => ({
      id: row.id,
      requestId: row.requestId,
      authorMemberId: row.authorMemberId,
      authorName: row.authorName,
      body: row.body,
      visibility: row.visibility as RequestComment['visibility'],
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /**
   * Adds a comment.
   *
   * An **internal** comment needs staff authority, or the field would be a way for
   * a resident to write something only staff can read — the opposite of what the
   * flag is for. A public one needs only what filing the request needed.
   */
  async add(
    scope: TenantScope,
    requestId: string,
    input: AddCommentRequest,
  ): Promise<RequestComment> {
    const visibility = input.visibility ?? 'public';
    if (visibility === 'internal' && !isStaff(scope.permissions)) {
      throw new AppError('FORBIDDEN', 403, 'لا تملك صلاحية كتابة ملاحظة داخلية.');
    }

    return withTenant(this.db, scope.tenantId, async (tx) => {
      await requireVisibleRequest(tx, scope, requestId);

      const [row] = await tx
        .insert(requestComments)
        .values({
          tenantId: scope.tenantId,
          requestId,
          authorMemberId: scope.membershipId,
          body: input.body,
          visibility,
        })
        .returning();
      if (!row) throw new Error('addComment: insert returned no row');

      // One event per mutation, and the event deliberately does **not** carry the
      // body: the timeline says an internal note was added, and the note itself
      // stays behind the comments endpoint's filter.
      await tx.insert(activityEvents).values({
        tenantId: scope.tenantId,
        requestId,
        type: 'comment',
        actorMemberId: scope.membershipId,
        data: { commentId: row.id, visibility },
      });

      const [author] = await tx
        .select({ name: users.name })
        .from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(eq(organizationMembers.id, scope.membershipId));

      return {
        id: row.id,
        requestId,
        authorMemberId: row.authorMemberId,
        authorName: author?.name ?? '',
        body: row.body,
        visibility: row.visibility as RequestComment['visibility'],
        createdAt: row.createdAt.toISOString(),
      };
    });
  }
}

/** Whether this caller is staff — the test for seeing internal notes. */
export function isStaff(permissions: ReadonlySet<PermissionKey>): boolean {
  return permissions.has('request.view_all') || permissions.has('workorder.update_status');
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
