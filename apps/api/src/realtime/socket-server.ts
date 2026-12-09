import {
  REALTIME_EVENTS,
  realtimeAudience,
  realtimeRooms,
  realtimeWireEvent,
} from '@fixflow/shared';
import { Server } from 'socket.io';
import { z } from 'zod';

import { isStaff } from '../modules/maintenance/activity.js';

import type { RealtimeEmitter } from './emitter.js';
import type { RealtimeTicketClaims, RealtimeTicketStore } from './tickets.js';
import type { PermissionKey } from '@fixflow/shared';
import type { Server as HttpServer } from 'node:http';
import type { Logger } from 'pino';

/**
 * The Socket.IO server: one handshake gate, four rooms per connection, and a
 * publish path that reuses the shared audience rule (P8-T4).
 *
 * The shape of a connection is deliberately small. On connect the socket joins
 *
 *   - `user:<userId>`    — the handle forced disconnection uses;
 *   - `org:<tenantId>`   — every live connection in the tenant;
 *   - `member:<tenantId>:<membershipId>` — this person's inbox;
 *   - `staff:<tenantId>` — only when the membership is staff (`isStaff`), so the
 *     internal-note audience is decided from the *membership*, never the socket.
 *
 * `request:<tenantId>:<requestId>` is the only room joined on behalf of the
 * client, and it is authorised against the same visibility rule the REST detail
 * endpoint uses — see `RealtimeSocketServerOptions.canViewRequest`.
 *
 * Authentication happens once, in the middleware, and comes from a one-time
 * ticket (ruling R14). Nothing after the handshake trusts a client-supplied id:
 * the tenant and the membership are the ticket's claims, which the route wrote
 * from the session.
 */
export interface RealtimePrincipal {
  userId: string;
  tenantId: string;
  membershipId: string;
  permissions: ReadonlySet<PermissionKey>;
}

/** The part of the ticket store the handshake needs. Narrowed for tests. */
type RealtimeTicketGate = Pick<RealtimeTicketStore, 'consume'>;

export interface RealtimeSocketServerOptions {
  /** The same `http.Server` Express is listening on; Socket.IO upgrades it. */
  httpServer: HttpServer;
  tickets: RealtimeTicketGate;
  /**
   * Whether the session the ticket was minted from is still live. A ticket is a
   * sixty-second capability, but logging out or removing the membership must
   * invalidate it immediately rather than letting it re-open an evicted socket.
   */
  isSessionLive: (sessionId: string) => Promise<boolean>;
  /**
   * Whether this principal may see this request.
   *
   * Expected to call the REST visibility rule (`requireVisibleRequest`) rather
   * than re-implement it. A `false` is answered with the same `404` the detail
   * endpoint gives: the socket must not become an existence oracle either.
   */
  canViewRequest: (principal: RealtimePrincipal, requestId: string) => Promise<boolean>;
  logger?: Pick<Logger, 'warn' | 'debug'>;
  /** Browser origins allowed to open the socket. Empty means same-origin only. */
  corsOrigins?: readonly string[];
  /**
   * Installs a cross-process adapter (the Redis one in production). Called once,
   * before any connection is accepted. Omitted by tests, which run one node.
   */
  configureAdapter?: (io: Server) => void;
}

export interface RealtimeSocketServer {
  readonly io: Server;
  readonly emitter: RealtimeEmitter;
  /** Disconnects every socket and closes the HTTP server Socket.IO was bound to. */
  close(): Promise<void>;
}

const subscribePayloadSchema = z.object({ requestId: z.string().uuid() }).or(
  z
    .string()
    .uuid()
    .transform((requestId) => ({ requestId })),
);

type SubscribeAck =
  | { ok: true; requestId: string }
  | { ok: false; code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'INTERNAL_ERROR' };

export function attachRealtime(options: RealtimeSocketServerOptions): RealtimeSocketServer {
  const origins = options.corsOrigins ?? [];

  const io = new Server(options.httpServer, {
    // The browser never needs the bundled client: the web app imports
    // `socket.io-client` from its own bundle.
    serveClient: false,
    path: '/socket.io',
    // The socket authenticates with a ticket, not a cookie, so CORS never needs
    // credentials. Listing the allowed origins still stops a random page from
    // opening a connection and probing the endpoint's behaviour.
    cors: { origin: origins.length > 0 ? [...origins] : false, credentials: false },
    // Long polling is kept: a corporate proxy that strips Upgrade should degrade
    // to HTTP polling, not to a dead bell.
    transports: ['websocket', 'polling'],
  });

  options.configureAdapter?.(io);

  io.use((socket, next) => {
    void (async () => {
      try {
        const ticket = readTicket(socket.handshake);
        if (ticket === null) {
          next(new Error('UNAUTHORIZED'));
          return;
        }

        const claims = await options.tickets.consume(ticket);
        if (claims === null) {
          // Same answer for missing, expired and reused: a prober learns nothing.
          next(new Error('UNAUTHORIZED'));
          return;
        }

        // The ticket carries the session it came from. A logout, password reset,
        // suspension or removal destroys that session, so an outstanding ticket
        // cannot re-open a socket the revocation just evicted.
        if (!(await options.isSessionLive(claims.sessionId))) {
          next(new Error('UNAUTHORIZED'));
          return;
        }

        socket.data['principal'] = principalFromClaims(claims);
        next();
      } catch (error) {
        // A Redis outage must not look like an authorisation decision, but it
        // cannot grant one either: fail closed.
        options.logger?.warn({ err: error }, 'realtime handshake failed');
        next(new Error('UNAUTHORIZED'));
      }
    })();
  });

  io.on('connection', (socket) => {
    const principal = readPrincipal(socket.data);

    void Promise.resolve(socket.join(roomsFor(principal))).catch((error: unknown) =>
      options.logger?.warn({ err: error }, 'realtime join failed'),
    );

    socket.on('request.subscribe', (payload: unknown, ack: unknown) => {
      const reply = ackReply(ack);
      void (async () => {
        const parsed = subscribePayloadSchema.safeParse(payload);
        if (!parsed.success) {
          reply({ ok: false, code: 'INVALID_REQUEST' });
          return;
        }

        const { requestId } = parsed.data;
        try {
          if (!(await options.canViewRequest(principal, requestId))) {
            reply({ ok: false, code: 'NOT_FOUND' });
            return;
          }
          await socket.join(realtimeRooms.request(principal.tenantId, requestId));
          reply({ ok: true, requestId });
        } catch (error) {
          options.logger?.warn({ err: error }, 'realtime subscribe failed');
          reply({ ok: false, code: 'INTERNAL_ERROR' });
        }
      })();
    });

    socket.on('request.unsubscribe', (payload: unknown, ack: unknown) => {
      const reply = ackReply(ack);
      const parsed = subscribePayloadSchema.safeParse(payload);
      if (!parsed.success) {
        reply({ ok: false, code: 'INVALID_REQUEST' });
        return;
      }
      void Promise.resolve(
        socket.leave(realtimeRooms.request(principal.tenantId, parsed.data.requestId)),
      )
        .then(() => reply({ ok: true, requestId: parsed.data.requestId }))
        .catch((error: unknown) => {
          options.logger?.warn({ err: error }, 'realtime unsubscribe failed');
          reply({ ok: false, code: 'INTERNAL_ERROR' });
        });
    });
  });

  const emitter: RealtimeEmitter = {
    publish(signal) {
      try {
        const { event, payload } = realtimeWireEvent(signal);
        // One emit, many rooms: `io.to(rooms)` unions the audience, so the
        // recipient of two rooms still receives the event once.
        io.to(realtimeAudience(signal)).emit(event, payload);
      } catch (error) {
        // The write already committed. A broken broker must not undo it.
        options.logger?.warn({ err: error, type: signal.type }, 'realtime publish failed');
      }
    },

    evictUser(userId) {
      try {
        const room = realtimeRooms.user(userId);
        io.to(room).emit(REALTIME_EVENTS.SESSION_REVOKED, { userId });
        // `true` closes the underlying connection rather than only removing it
        // from rooms, so a client cannot keep a half-open socket and reconnect
        // with the same dead ticket.
        io.in(room).disconnectSockets(true);
      } catch (error) {
        options.logger?.warn({ err: error }, 'realtime eviction failed');
      }
    },
  };

  return {
    io,
    emitter,
    async close() {
      // Also closes the HTTP server: Socket.IO owns the upgrade now. The
      // composition root awaits this instead of `server.close()`.
      await io.close();
    },
  };
}

function principalFromClaims(claims: RealtimeTicketClaims): RealtimePrincipal {
  return {
    userId: claims.userId,
    tenantId: claims.tenantId,
    membershipId: claims.membershipId,
    permissions: new Set(claims.permissions),
  };
}

function roomsFor(principal: RealtimePrincipal): string[] {
  const rooms = [
    realtimeRooms.user(principal.userId),
    realtimeRooms.org(principal.tenantId),
    realtimeRooms.member(principal.tenantId, principal.membershipId),
  ];
  if (isStaff(principal.permissions)) rooms.push(realtimeRooms.staff(principal.tenantId));
  return rooms;
}

/**
 * Reads the ticket from the handshake.
 *
 * `auth.ticket` is the normal channel; the query string is accepted because
 * Socket.IO's client drops `auth` on a polling-only transport in some proxies.
 * Both are opaque and single-use, so a ticket in a URL is no worse than one in a
 * handshake — it still dies on first use and never carries authority itself.
 */
function readTicket(handshake: { auth?: unknown; query: Record<string, unknown> }): string | null {
  const auth = handshake.auth;
  if (typeof auth === 'object' && auth !== null) {
    const ticket = (auth as Record<string, unknown>)['ticket'];
    if (typeof ticket === 'string' && ticket !== '') return ticket;
  }

  const query = handshake.query['ticket'];
  if (typeof query === 'string' && query !== '') return query;

  return null;
}

function readPrincipal(data: Record<string, unknown>): RealtimePrincipal {
  const principal = data['principal'];
  if (typeof principal !== 'object' || principal === null) {
    // Unreachable: the middleware attaches it or refuses the connection. A throw
    // here is the honest answer if that ever stops being true.
    throw new Error('Realtime socket connected without a principal.');
  }
  return principal as RealtimePrincipal;
}

function ackReply(ack: unknown): (result: SubscribeAck) => void {
  if (typeof ack !== 'function') return () => undefined;
  const reply = ack as (result: SubscribeAck) => void;
  let answered = false;
  return (result) => {
    if (answered) return;
    answered = true;
    reply(result);
  };
}
