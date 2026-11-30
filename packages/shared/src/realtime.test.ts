import { describe, expect, it } from 'vitest';

import {
  REALTIME_EVENTS,
  realtimeAudience,
  realtimeRooms,
  realtimeWireEvent,
  type RealtimeSignal,
} from './realtime.js';

/**
 * The audience rule is the security boundary of the realtime channel, so it is
 * tested where it is written rather than only through a socket. A socket test
 * proves one path works; this proves the rule for every variant, including the
 * one the worker publishes and the API never sees.
 */
const TENANT = '0198a000-0000-7000-8000-000000000001';
const OTHER_TENANT = '0198a000-0000-7000-8000-000000000002';
const REQUEST = '0198a000-0000-7000-8000-0000000000aa';
const RESIDENT = '0198a000-0000-7000-8000-0000000000bb';
const TECHNICIAN = '0198a000-0000-7000-8000-0000000000cc';

describe('realtime audience', () => {
  it('delivers an internal note to staff only, never to the resident it is about', () => {
    const signal: RealtimeSignal = {
      type: 'comment.created',
      tenantId: TENANT,
      requestId: REQUEST,
      commentId: '0198a000-0000-7000-8000-0000000000dd',
      visibility: 'internal',
      requesterMemberId: RESIDENT,
    };

    const rooms = realtimeAudience(signal);

    expect(rooms).toEqual([realtimeRooms.staff(TENANT)]);
    expect(rooms).not.toContain(realtimeRooms.member(TENANT, RESIDENT));
    expect(rooms).not.toContain(realtimeRooms.org(TENANT));
  });

  it('delivers a public comment to staff and to the requester', () => {
    const rooms = realtimeAudience({
      type: 'comment.created',
      tenantId: TENANT,
      requestId: REQUEST,
      commentId: '0198a000-0000-7000-8000-0000000000dd',
      visibility: 'public',
      requesterMemberId: RESIDENT,
    });

    expect(rooms).toEqual([realtimeRooms.staff(TENANT), realtimeRooms.member(TENANT, RESIDENT)]);
  });

  it('keeps request traffic out of the tenant-wide room', () => {
    const rooms = realtimeAudience({
      type: 'request.created',
      tenantId: TENANT,
      requestId: REQUEST,
      requesterMemberId: RESIDENT,
      code: 'REQ-0001',
      status: 'new',
    });

    // A neighbour is a member of `org:` and would learn the id, the code and the
    // time of somebody else's request from an event aimed at the queue.
    expect(rooms).not.toContain(realtimeRooms.org(TENANT));
    expect(rooms).toContain(realtimeRooms.staff(TENANT));
    expect(rooms).toContain(realtimeRooms.member(TENANT, RESIDENT));
  });

  it('sends an assignment to the assignee as well as to staff', () => {
    const rooms = realtimeAudience({
      type: 'workorder.assigned',
      tenantId: TENANT,
      requestId: REQUEST,
      workOrderId: '0198a000-0000-7000-8000-0000000000ee',
      memberId: TECHNICIAN,
      role: 'lead',
    });

    expect(rooms).toContain(realtimeRooms.member(TENANT, TECHNICIAN));
  });

  it('sends a notification to its recipient and to nobody else', () => {
    const rooms = realtimeAudience({
      type: 'notification.created',
      tenantId: TENANT,
      recipientMemberId: TECHNICIAN,
      notificationId: '0198a000-0000-7000-8000-0000000000ff',
      notificationType: 'work_order_assigned',
    });

    expect(rooms).toEqual([realtimeRooms.member(TENANT, TECHNICIAN)]);
  });

  it('treats an SLA breach as operations information', () => {
    const rooms = realtimeAudience({
      type: 'sla.breached',
      tenantId: TENANT,
      requestId: REQUEST,
      level: 2,
      reason: 'resolution_missed',
    });

    expect(rooms).toEqual([realtimeRooms.staff(TENANT)]);
  });

  it('prefixes member and request rooms with the tenant, so an id cannot collide', () => {
    expect(realtimeRooms.member(TENANT, RESIDENT)).not.toBe(
      realtimeRooms.member(OTHER_TENANT, RESIDENT),
    );
    expect(realtimeRooms.request(TENANT, REQUEST)).not.toBe(
      realtimeRooms.request(OTHER_TENANT, REQUEST),
    );
  });
});

describe('realtime wire event', () => {
  it('names the event and sends ids, never content', () => {
    const wire = realtimeWireEvent({
      type: 'comment.created',
      tenantId: TENANT,
      requestId: REQUEST,
      commentId: '0198a000-0000-7000-8000-0000000000dd',
      visibility: 'public',
      requesterMemberId: RESIDENT,
    });

    expect(wire.event).toBe(REALTIME_EVENTS.COMMENT_CREATED);
    expect(wire.payload).toEqual({
      tenantId: TENANT,
      requestId: REQUEST,
      commentId: '0198a000-0000-7000-8000-0000000000dd',
      visibility: 'public',
      requesterMemberId: RESIDENT,
    });
  });
});
