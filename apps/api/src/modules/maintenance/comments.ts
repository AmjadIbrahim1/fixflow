import {
  activityEvents,
  organizationMembers,
  requestComments,
  users,
  withTenant,
  type Database,
} from '@fixflow/db';
import { AppError } from '@fixflow/shared';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { announceNotifications, notifyComment } from '../notifications/producer.js';

import { isStaff, requireVisibleRequest } from './activity.js';

import type { TenantScope } from '../../lib/tenant-scope.js';
import type { RealtimeEmitter } from '../../realtime/emitter.js';
import type { NotificationScheduler } from '../notifications/producer.js';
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
  /**
   * The realtime hint publisher (P8-T4). An internal note is published to the
   * staff room only — the audience rule lives in `@fixflow/shared`, so this class
   * does not decide who may overhear it.
   */
  realtime?: RealtimeEmitter;
  /** Queues the batched notification email (P8-T3). Optional for unit tests. */
  notifications?: NotificationScheduler;
  /** Reports a post-commit queue failure without failing the mutation. */
  onBackgroundError?: (error: unknown, context: string) => void;
}

export class CommentService {
  private readonly db: Database;
  private readonly realtime: RealtimeEmitter | undefined;
  private readonly notifications: NotificationScheduler | undefined;
  private readonly onBackgroundError: ((error: unknown, context: string) => void) | undefined;

  constructor(options: CommentServiceOptions) {
    this.db = options.db;
    this.realtime = options.realtime;
    this.notifications = options.notifications;
    this.onBackgroundError = options.onBackgroundError;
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

    const added = await withTenant(this.db, scope.tenantId, async (tx) => {
      const request = await requireVisibleRequest(tx, scope, requestId);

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

      // Inside the transaction: a rolled-back comment must not leave a
      // notification pointing at a thread that never changed.
      const created = await notifyComment(tx, {
        tenantId: scope.tenantId,
        actorMemberId: scope.membershipId,
        requesterMemberId: request.requesterMemberId,
        requestId,
        commentId: row.id,
        visibility: row.visibility as 'public' | 'internal',
        authorIsStaff: isStaff(scope.permissions),
      });

      return {
        comment: {
          id: row.id,
          requestId,
          authorMemberId: row.authorMemberId,
          authorName: author?.name ?? '',
          body: row.body,
          visibility: row.visibility as RequestComment['visibility'],
          createdAt: row.createdAt.toISOString(),
        },
        requesterMemberId: request.requesterMemberId,
        created,
      };
    });

    const comment = added.comment;

    // Committed. One digest per request, one hint per new inbox row; a queue
    // outage is reported and swallowed because the comment already exists.
    await announceNotifications({
      created: added.created,
      tenantId: scope.tenantId,
      requestId,
      notifications: this.notifications,
      realtime: this.realtime,
      onBackgroundError: this.onBackgroundError,
    });

    // After the commit, and to the audience the shared rule names: an internal
    // note never reaches the resident's room, a public one reaches staff and the
    // requester. The payload carries the comment id, not the body (Q78).
    this.realtime?.publish({
      type: 'comment.created',
      tenantId: scope.tenantId,
      requestId,
      commentId: comment.id,
      visibility,
      requesterMemberId: added.requesterMemberId,
    });

    return comment;
  }
}
