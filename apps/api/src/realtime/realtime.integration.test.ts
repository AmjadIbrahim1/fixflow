import { createServer, type Server as HttpServer } from 'node:http';

import { realtimeRooms } from '@fixflow/shared';
import { io as ioClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, request } from '../../test/helpers/app.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { FakeRedis } from '../../test/helpers/fake-redis.js';
import { createTenantFlow, type TenantFlow } from '../../test/helpers/tenant-flow.js';
import { InMemoryEmailQueue } from '../lib/email-queue.js';
import { AuthService } from '../modules/auth/service.js';
import { SessionCookie } from '../modules/auth/session-cookie.js';
import { SessionStore } from '../modules/auth/session-store.js';
import { ActivityService } from '../modules/maintenance/activity.js';
import { CommentService } from '../modules/maintenance/comments.js';
import { MaintenanceService } from '../modules/maintenance/service.js';
import { MembershipService } from '../modules/memberships/service.js';
import { OrganizationService } from '../modules/organizations/service.js';
import { PropertyService } from '../modules/properties/service.js';

import {
  attachRealtime,
  type RealtimePrincipal,
  type RealtimeSocketServer,
} from './socket-server.js';
import { RealtimeTicketStore } from './tickets.js';

import type { Agent } from 'supertest';

/**
 * The realtime channel over a real WebSocket (P8-T4).
 *
 * Every assertion here is about a *boundary* rather than about Socket.IO: who
 * cannot open a connection, who cannot hear an event, and what happens to a
 * socket when the membership behind it goes away. Those are the four failures
 * that would be incidents — a stolen ticket, a neighbour's event, an internal
 * note reaching the resident, a removed member still listening — and none of
 * them can be observed without a socket that actually connects and an emitter
 * that actually publishes.
 *
 * The suite runs one Socket.IO node (no Redis adapter) and shares a `FakeRedis`
 * between the ticket store the route writes to and the store the handshake reads
 * from, which is exactly the relationship the adapter would give two processes.
 */
const APP_ORIGIN = 'https://app.fixflow.test';

/** How long to wait for something that must *not* arrive. */
const QUIET_MS = 400;

describe('realtime', () => {
  let tdb: TestDatabase;
  let emailQueue: InMemoryEmailQueue;
  let app: ReturnType<typeof createTestApp>;
  let flow: TenantFlow;
  let redis: FakeRedis;
  let tickets: RealtimeTicketStore;
  let httpServer: HttpServer;
  let realtime: RealtimeSocketServer;
  let maintenance: MaintenanceService;
  let origin: string;
  let sockets: Socket[];

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
    sockets = [];

    emailQueue = new InMemoryEmailQueue();
    redis = new FakeRedis();
    tickets = new RealtimeTicketStore(redis);
    const sessions = new SessionStore(new FakeRedis(), { ttlSeconds: 3_600 });
    const organizations = new OrganizationService({ db: tdb.db, sessions });

    // The socket server is built before the services because they need its
    // emitter, while `canViewRequest` is filled in once the service that owns the
    // visibility rule exists. The same ordering problem the composition root
    // solves with a forwarder, solved here with one late-bound closure.
    let canView: (principal: RealtimePrincipal, requestId: string) => Promise<boolean> = () =>
      Promise.resolve(false);

    httpServer = createServer();
    realtime = attachRealtime({
      httpServer,
      tickets,
      isSessionLive: async (sessionId) => (await sessions.read(sessionId)) !== null,
      canViewRequest: (principal, requestId) => canView(principal, requestId),
    });

    const memberships = new MembershipService({
      db: tdb.db,
      sessions,
      emailQueue,
      webBaseUrl: APP_ORIGIN,
      realtime: realtime.emitter,
    });

    maintenance = new MaintenanceService({ db: tdb.db, realtime: realtime.emitter });
    canView = (principal, requestId) =>
      maintenance.canView(
        {
          tenantId: principal.tenantId,
          membershipId: principal.membershipId,
          permissions: principal.permissions,
        },
        requestId,
      );

    app = createTestApp({
      env: { corsOrigins: [APP_ORIGIN] },
      dependencies: {
        auth: new AuthService({ db: tdb.db, emailQueue, sessions, webBaseUrl: APP_ORIGIN }),
        organizations,
        memberships,
        properties: new PropertyService({ db: tdb.db }),
        maintenance,
        comments: new CommentService({ db: tdb.db, realtime: realtime.emitter }),
        activity: new ActivityService({ db: tdb.db }),
        realtimeTickets: tickets,
        sessionCookie: new SessionCookie({
          name: 'ff_session',
          secret: 'test-session-secret-at-least-32-characters',
          secure: false,
          maxAgeSeconds: 3_600,
        }),
      },
      enableDocs: false,
    });
    flow = createTenantFlow(app, emailQueue);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('realtime test server did not get a port');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    for (const socket of sockets) socket.disconnect();
    // `close()` also closes the HTTP server, which Socket.IO upgraded.
    await realtime.close();
  });

  /** A tenant with an admin (staff) and one resident. */
  async function tenant(suffix: string) {
    const admin = await flow.signIn(`rt-admin-${suffix}@example.test`);
    const organizationId = await flow.createTenant(admin, `rt-${suffix}`);
    const property = await admin
      .post(`/api/v1/organizations/${organizationId}/properties`)
      .send({ name: `Realtime ${suffix}`, code: `RT-${suffix}` });
    const resident = await flow.addResident(
      admin,
      organizationId,
      `rt-resident-${suffix}@example.test`,
    );

    return { admin, organizationId, propertyId: property.body.id as string, resident };
  }

  async function fileRequest(
    resident: Agent,
    organizationId: string,
    propertyId: string,
    title = 'Leaking tap',
  ): Promise<string> {
    const created = await resident
      .post(`/api/v1/organizations/${organizationId}/maintenance-requests`)
      .send({ propertyId, title, description: 'Water under the sink.' });
    if (created.status !== 201) {
      throw new Error(`fileRequest: answered ${created.status} ${JSON.stringify(created.body)}`);
    }
    return created.body.request.id as string;
  }

  async function getTicket(agent: Agent): Promise<string> {
    const response = await agent.post('/api/v1/realtime/ticket').send({});
    if (response.status !== 201) {
      throw new Error(`getTicket: answered ${response.status}`);
    }
    return response.body.ticket as string;
  }

  async function connect(ticket: string): Promise<Socket> {
    const socket = ioClient(origin, {
      auth: { ticket },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket did not connect')), 3_000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return socket;
  }

  it('issues a single-use ticket and refuses a handshake without one', async () => {
    const t = await tenant('ticket');

    // No session, no ticket: the route is a tenant route, not a public one.
    const unauthenticated = await request(app).post('/api/v1/realtime/ticket').send({});
    expect(unauthenticated.status).toBe(401);

    const issued = await t.admin.post('/api/v1/realtime/ticket').send({});
    expect(issued.status).toBe(201);
    expect(typeof issued.body.ticket).toBe('string');
    expect(new Date(issued.body.expiresAt).getTime()).toBeGreaterThan(Date.now());

    // A ticket buys one connection, exactly.
    const first = await connect(issued.body.ticket);
    expect(first.connected).toBe(true);
    first.disconnect();

    await expect(connect(issued.body.ticket)).rejects.toThrow('UNAUTHORIZED');

    // A ticket that never existed is the same answer.
    await expect(connect('not-a-real-ticket')).rejects.toThrow('UNAUTHORIZED');

    const fresh = await connect(await getTicket(t.admin));
    expect(fresh.connected).toBe(true);
  });

  it('never delivers one tenant’s events to another tenant’s socket', async () => {
    const a = await tenant('a');
    const b = await tenant('b');

    const adminA = await connect(await getTicket(a.admin));
    const adminB = await connect(await getTicket(b.admin));

    const toA = once(adminA, 'request.created');
    const toB = collect(adminB, ['request.created', 'request.updated', 'comment.created']);

    const requestId = await fileRequest(a.resident.agent, a.organizationId, a.propertyId);

    const received = await toA;
    expect(received['requestId']).toBe(requestId);
    expect(received['tenantId']).toBe(a.organizationId);

    expect(await toB.settled(QUIET_MS)).toEqual([]);
  });

  it('keeps an internal note off the requester’s socket but sends the public comment', async () => {
    const t = await tenant('notes');
    const requestId = await fileRequest(t.resident.agent, t.organizationId, t.propertyId);

    const residentSocket = await connect(await getTicket(t.resident.agent));
    const adminSocket = await connect(await getTicket(t.admin));

    // The staff note: staff hear it, the resident does not (edgeCases Q24/Q78).
    const watcher = collect(residentSocket, ['comment.created', 'notification.created']);
    const staffHeard = once(adminSocket, 'comment.created');

    const internal = await t.admin
      .post(`/api/v1/organizations/${t.organizationId}/maintenance-requests/${requestId}/comments`)
      .send({
        body: 'Vendor quoted 4000 EGP — do not tell the tenant yet.',
        visibility: 'internal',
      });
    expect(internal.status).toBe(201);

    const heard = await staffHeard;
    expect(heard['visibility']).toBe('internal');

    // A resident is told about a *public* reply, never about the internal one.
    const quiet = await watcher.settled(QUIET_MS);
    expect(quiet.filter((event) => event.event === 'comment.created')).toEqual([]);

    const publicReply = once(residentSocket, 'comment.created');
    const posted = await t.admin
      .post(`/api/v1/organizations/${t.organizationId}/maintenance-requests/${requestId}/comments`)
      .send({ body: 'A technician will visit tomorrow morning.' });
    expect(posted.status).toBe(201);

    const publicEvent = await publicReply;
    expect(publicEvent['visibility']).toBe('public');
    expect(publicEvent['commentId']).toBe(posted.body.id);
    // The event is a signal, not a copy of the row: a comment body must never
    // travel on a room that other members of staff can subscribe to.
    expect(publicEvent['body']).toBeUndefined();
    expect(JSON.stringify(publicEvent)).not.toContain('technician will visit');
    expect(heard['body']).toBeUndefined();
  });

  it('authorises request.subscribe with the REST visibility rule', async () => {
    const a = await tenant('subscribe-a');
    const b = await tenant('subscribe-b');

    const requestId = await fileRequest(a.resident.agent, a.organizationId, a.propertyId);
    const second = await flow.addResident(
      a.admin,
      a.organizationId,
      'rt-subscribe-neighbour@example.test',
    );
    const neighbourSocket = await connect(await getTicket(second.agent));
    const strangerSocket = await connect(await getTicket(b.resident.agent));
    const requesterSocket = await connect(await getTicket(a.resident.agent));

    // A stranger's request is "not found", never "forbidden": the socket must not
    // become an existence oracle for ids the caller cannot see.
    expect(await subscribe(neighbourSocket, requestId)).toEqual({
      ok: false,
      code: 'NOT_FOUND',
    });
    expect(await subscribe(strangerSocket, requestId)).toEqual({ ok: false, code: 'NOT_FOUND' });

    expect(await subscribe(requesterSocket, requestId)).toEqual({ ok: true, requestId });

    const room = realtimeRooms.request(a.organizationId, requestId);
    expect(await socketIdsIn(room)).toContain(requesterSocket.id);
    expect(await socketIdsIn(room)).not.toContain(neighbourSocket.id);

    expect(await unsubscribe(requesterSocket, requestId)).toEqual({ ok: true, requestId });
    expect(await socketIdsIn(room)).not.toContain(requesterSocket.id);

    // A malformed payload is refused without touching the visibility rule.
    expect(
      await emitWithAck(requesterSocket, 'request.subscribe', { requestId: 'not-a-uuid' }),
    ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  });

  it('revokes a removed member’s socket and empties their rooms', async () => {
    const t = await tenant('evict');
    const requestId = await fileRequest(t.resident.agent, t.organizationId, t.propertyId);

    const residentSocket = await connect(await getTicket(t.resident.agent));
    const requesterMemberId = t.resident.membershipId;

    const memberRoom = realtimeRooms.member(t.organizationId, requesterMemberId);
    const requestRoom = realtimeRooms.request(t.organizationId, requestId);
    expect(await socketIdsIn(memberRoom)).toContain(residentSocket.id);

    const revoked = once(residentSocket, 'session.revoked');
    const gone = new Promise<void>((resolve) => residentSocket.once('disconnect', () => resolve()));

    // Removing the membership closes the second door as well as the first: the
    // sessions are destroyed and the socket is forcibly disconnected.
    const removed = await t.admin.delete(
      `/api/v1/organizations/${t.organizationId}/members/${requesterMemberId}`,
    );
    expect(removed.status).toBe(204);

    expect((await revoked)['userId']).toBeTruthy();
    await gone;
    expect(residentSocket.connected).toBe(false);

    expect(await socketIdsIn(memberRoom)).toEqual([]);
    expect(await socketIdsIn(requestRoom)).toEqual([]);

    // The admin's own socket is untouched by somebody else's removal.
    const adminSocket = await connect(await getTicket(t.admin));
    expect(await socketIdsIn(realtimeRooms.staff(t.organizationId))).toContain(adminSocket.id);
  });

  /** The socket ids currently in a room, as the adapter sees them. */
  async function socketIdsIn(room: string): Promise<string[]> {
    const members = await realtime.io.in(room).fetchSockets();
    return members.map((socket) => socket.id);
  }

  async function subscribe(socket: Socket, requestId: string) {
    return emitWithAck(socket, 'request.subscribe', { requestId });
  }

  async function unsubscribe(socket: Socket, requestId: string) {
    return emitWithAck(socket, 'request.unsubscribe', { requestId });
  }
});

/** Resolves with the first payload of `event`. Rejects if it never arrives. */
function once(socket: Socket, event: string, timeoutMs = 3_000): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`no ${event} within ${timeoutMs}ms`));
    }, timeoutMs);
    const handler = (payload: Record<string, string>) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

/**
 * Records every listed event until `settled(ms)` is awaited.
 *
 * An absence assertion needs a window, and the window has to start *before* the
 * action that might produce the event — otherwise the test only proves the event
 * was not already there.
 */
function collect(socket: Socket, events: readonly string[]) {
  const received: { event: string; payload: Record<string, string> }[] = [];
  const handlers = events.map((event) => {
    const handler = (payload: Record<string, string>) => received.push({ event, payload });
    socket.on(event, handler);
    return { event, handler };
  });

  return {
    async settled(ms: number): Promise<{ event: string; payload: Record<string, string> }[]> {
      await new Promise((resolve) => setTimeout(resolve, ms));
      for (const { event, handler } of handlers) socket.off(event, handler);
      return received;
    },
  };
}

/** Emits with an ack callback and resolves with the server's answer. */
function emitWithAck(socket: Socket, event: string, payload: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (answer: unknown) => resolve(answer));
  });
}
