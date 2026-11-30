/**
 * The realtime vocabulary (P8-T4).
 *
 * Three processes speak it — the API holds the Socket.IO server, the worker holds
 * a Redis emitter, the web client holds a socket — and none of them imports the
 * other. Event names, room names, payload shapes and **who may hear what** live
 * here so the three cannot disagree about the last item in particular.
 *
 * The audience rule is deliberately in this package rather than in the API's
 * socket layer. An event is delivered by *naming a room*, and a room decided by
 * the layer that happens to emit means the worker's `sla.breached` and the API's
 * `comment.created` would each answer "who is staff?" in their own way. The
 * answer matters most for internal notes (edgeCases Q24/Q78): a resident must not
 * be told that staff are discussing their request, and a test that only covers
 * the API path does not prove the worker's path.
 *
 * **Nothing here trusts a client.** Rooms are derived from ids the server already
 * holds (the tenant from the session, the recipient from the notification row),
 * never from anything the socket sent. `request:` rooms are the one exception —
 * they are joined on request — which is why the server authorises that join
 * against the same visibility rule the REST endpoints use.
 */

/** Event names on the wire. A client subscribes by name, so these are stable. */
export const REALTIME_EVENTS = {
  REQUEST_CREATED: 'request.created',
  REQUEST_UPDATED: 'request.updated',
  WORK_ORDER_ASSIGNED: 'workorder.assigned',
  WORK_ORDER_STATUS_CHANGED: 'workorder.status_changed',
  COMMENT_CREATED: 'comment.created',
  NOTIFICATION_CREATED: 'notification.created',
  SLA_BREACHED: 'sla.breached',
  SESSION_REVOKED: 'session.revoked',
} as const;

export type RealtimeEventName = (typeof REALTIME_EVENTS)[keyof typeof REALTIME_EVENTS];

/**
 * Client → server messages.
 *
 * A request room is joined explicitly because a socket that joined every room a
 * tenant owns would deliver the whole tenant's traffic to every browser tab. The
 * server answers `request.subscribe` with an ack carrying `ok` and, on refusal,
 * the same `404` answer the REST detail endpoint gives.
 */
export const REALTIME_CLIENT_EVENTS = {
  SUBSCRIBE_REQUEST: 'request.subscribe',
  UNSUBSCRIBE_REQUEST: 'request.unsubscribe',
} as const;

export type RealtimeClientEventName =
  (typeof REALTIME_CLIENT_EVENTS)[keyof typeof REALTIME_CLIENT_EVENTS];

/**
 * Room names.
 *
 * `member:` and `request:` carry the tenant prefix. The ids are UUIDv7 and
 * globally unique, so the prefix is not needed to make them distinct — it is
 * there so room membership can never be satisfied by an id from another tenant
 * even if one were somehow accepted. The tenant prefix costs nothing and turns a
 * hypothetical cross-tenant subscription into a room nobody is in.
 */
export const realtimeRooms = {
  /** Every live member of a tenant. Used for nothing today; kept for announcements. */
  org: (tenantId: string): string => `org:${tenantId}`,
  /** Every connection held by one person — the handle forced disconnection uses. */
  user: (userId: string): string => `user:${userId}`,
  /** One person's inbox inside one tenant. Notifications are membership-scoped. */
  member: (tenantId: string, memberId: string): string => `member:${tenantId}:${memberId}`,
  /** The audience allowed to read internal notes (see `isStaff`). */
  staff: (tenantId: string): string => `staff:${tenantId}`,
  /** An explicitly subscribed request. */
  request: (tenantId: string, requestId: string): string => `request:${tenantId}:${requestId}`,
} as const;

/**
 * A thing that happened, ready to be published.
 *
 * Each variant carries the ids the audience rule needs, and only ids: no comment
 * body, no resident name, no phone number (edgeCases Q78). The client already
 * knows how to fetch the rest, and an event that carries content cannot be
 * un-leaked once a bug puts it in the wrong room.
 */
export type RealtimeSignal =
  | {
      type: 'request.created';
      tenantId: string;
      requestId: string;
      requesterMemberId: string;
      code: string;
      status: string;
    }
  | {
      type: 'request.updated';
      tenantId: string;
      requestId: string;
      requesterMemberId: string;
      status: string;
    }
  | {
      type: 'workorder.assigned';
      tenantId: string;
      requestId: string;
      workOrderId: string;
      memberId: string;
      role: string;
    }
  | {
      type: 'workorder.status_changed';
      tenantId: string;
      requestId: string;
      workOrderId: string;
      requesterMemberId: string;
      status: string;
    }
  | {
      type: 'comment.created';
      tenantId: string;
      requestId: string;
      commentId: string;
      visibility: 'public' | 'internal';
      requesterMemberId: string;
    }
  | {
      type: 'notification.created';
      tenantId: string;
      recipientMemberId: string;
      notificationId: string;
      notificationType: string;
    }
  | {
      type: 'sla.breached';
      tenantId: string;
      requestId: string;
      level: number;
      reason: string;
    };

export type RealtimeSignalType = RealtimeSignal['type'];

/**
 * Who receives one event, expressed as rooms.
 *
 * The single place this is decided, for both processes and for the tests:
 *
 *  - **`request.created` / `request.updated`** go to staff and to the requester.
 *    Staff need the queue to move; the requester needs their own row to move, and
 *    they are a party to the request — but *not* to `org:`, or every resident
 *    would learn that a neighbour filed something at 02:00.
 *  - **`workorder.assigned`** goes to staff and to the assignee. The technician
 *    holds `workorder.update_status` (hence the staff room) already, so the second
 *    room is what makes the assignment land on a person who is not staff by the
 *    definition — a vendor.
 *  - **`comment.created`** with `visibility: 'internal'` goes to staff **only**.
 *    This is edge Q78 as code: the resident's own room is deliberately not named,
 *    so there is no path from an internal note to the person it is about.
 *  - **`notification.created`** goes to the recipient's inbox room. Not `org:` —
 *    the payload names a request the recipient was told about, and a neighbour has
 *    no business learning that.
 *  - **`sla.breached`** is operations information: staff only.
 */
export function realtimeAudience(signal: RealtimeSignal): string[] {
  switch (signal.type) {
    case 'request.created':
    case 'request.updated':
      return [
        realtimeRooms.staff(signal.tenantId),
        realtimeRooms.member(signal.tenantId, signal.requesterMemberId),
      ];
    case 'workorder.assigned':
      return [
        realtimeRooms.staff(signal.tenantId),
        realtimeRooms.member(signal.tenantId, signal.memberId),
      ];
    case 'workorder.status_changed':
      return [
        realtimeRooms.staff(signal.tenantId),
        realtimeRooms.member(signal.tenantId, signal.requesterMemberId),
      ];
    case 'comment.created':
      return signal.visibility === 'internal'
        ? [realtimeRooms.staff(signal.tenantId)]
        : [
            realtimeRooms.staff(signal.tenantId),
            realtimeRooms.member(signal.tenantId, signal.requesterMemberId),
          ];
    case 'notification.created':
      return [realtimeRooms.member(signal.tenantId, signal.recipientMemberId)];
    case 'sla.breached':
      return [realtimeRooms.staff(signal.tenantId)];
  }
}

/**
 * The event name and body a client receives.
 *
 * `type` becomes the event name; the body keeps `tenantId` so a client holding two
 * sessions can ignore an event for the other one, and every other field so the
 * client can target its cache keys without a second request.
 */
export function realtimeWireEvent(signal: RealtimeSignal): {
  event: RealtimeEventName;
  payload: Record<string, string | number>;
} {
  const { type, ...rest } = signal;
  return {
    event: type as RealtimeEventName,
    payload: rest as Record<string, string | number>,
  };
}
