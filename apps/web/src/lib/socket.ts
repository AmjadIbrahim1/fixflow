import { REALTIME_CLIENT_EVENTS } from '@fixflow/shared';
import { io } from 'socket.io-client';

import { api } from './http';

import type { RealtimeTicketResponse } from '@fixflow/contracts';
import type { RealtimeEventName, RealtimeSignal } from '@fixflow/shared';

/**
 * The browser's half of the realtime channel (P8-T4).
 *
 * ## Why a ticket and not the session cookie
 *
 * The socket handshake cannot be an authenticated HTTP request: the browser sends
 * it outside the app's fetch wrapper, so there is no error envelope and no 401
 * handling — a cookie-authenticated socket and an unauthenticated one both end up
 * as a silent `connect_error`. Instead the app asks the REST API for a one-time
 * ticket (ruling R14) and presents it in the handshake. The ticket is burned by
 * the first use (`GETDEL`), which is exactly the property a reconnect needs:
 * every connection attempt, including a retry after a network blip, must fetch a
 * new one. Socket.IO's `auth` callback is invoked before *each* attempt, so it is
 * the one place where "always fresh, never cached" can be guaranteed structurally
 * rather than by remembering to clear a variable.
 *
 * ## What the client is allowed to know
 *
 * Events carry ids and enum-ish strings only — never a comment body, a resident's
 * name or a phone number. A realtime event is a cache-invalidation hint; the data
 * itself is always fetched over REST, which is where visibility is enforced. That
 * is why nothing here is typed as state: a handler decides what to refetch.
 *
 * ## Testability
 *
 * The socket is constructed through `socketFactory` and the ticket through
 * `getTicket`, so a unit test drives the whole module with a fake socket and never
 * opens a connection. Both defaults are the real things.
 */

/**
 * Payload shapes, one per event, derived from the shared signal union.
 *
 * Derived rather than hand-written: the audience rule and the wire format live in
 * `@fixflow/shared`, and a field added there should become available here without
 * a second edit that can disagree.
 */
export type RealtimePayloads = {
  [S in RealtimeSignal as S['type']]: Omit<S, 'type'>;
} & {
  /** Sent just before the server closes the socket of a removed member. */
  'session.revoked': { userId: string };
};

/**
 * The connection states the UI can render.
 *
 * `error` is not `disconnected`: a dropped socket reconnects on its own, while a
 * refused handshake means the ticket or the membership is gone and retrying with
 * the same credentials cannot help. The bell needs to tell those apart.
 */
export type RealtimeStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

/** The server's answer to `request.subscribe` / `request.unsubscribe`. */
export type SubscribeAck =
  | { ok: true; requestId: string }
  | { ok: false; code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'INTERNAL_ERROR' | 'TIMEOUT' };

/**
 * The slice of `socket.io-client` this module uses.
 *
 * Narrowed on purpose: the client is a large, event-emitter-shaped object, and
 * consuming it through a small interface means the tests can implement it in a few
 * lines instead of mocking a manager, a transport and an engine.
 */
export interface RealtimeSocket {
  readonly connected: boolean;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
  emit(event: string, payload: unknown, ack?: (response: unknown) => void): void;
  disconnect(): void;
}

/** What the factory is told when the socket is built. */
export interface RealtimeSocketOptions {
  /**
   * Called before every connection attempt, first one included.
   *
   * Receives the handshake `auth` object. An empty object means "no ticket": the
   * server refuses with `UNAUTHORIZED`, which is the correct outcome when the
   * ticket request itself failed.
   */
  auth: (callback: (data: { ticket?: string }) => void) => void;
}

export type RealtimeSocketFactory = (options: RealtimeSocketOptions) => RealtimeSocket;

/** How long a subscribe waits for the server's ack before giving up. */
const SUBSCRIBE_TIMEOUT_MS = 8_000;

/**
 * Asks the API for a one-time ticket.
 *
 * Exported separately because it is also the whole of what a reconnect does, and
 * asserting on it directly is clearer than asserting on a captured callback.
 */
export async function fetchRealtimeTicket(): Promise<string> {
  const response = await api.post<RealtimeTicketResponse>('/realtime/ticket');
  return response.ticket;
}

/**
 * Builds the real socket.
 *
 * Same origin, always: Vite proxies `/socket.io` in development and the web host
 * rewrites it in production, exactly like `/api`. That keeps the handshake out of
 * cross-origin CORS negotiation in every environment, so the only thing that can
 * fail is the ticket.
 *
 * No explicit `transports`: the default (polling, then upgrade to websocket) is
 * the resilient choice. A proxy that strips `Upgrade` degrades to HTTP polling,
 * which still delivers events; forcing websocket would turn that proxy into a
 * dead bell.
 */
function defaultSocketFactory(options: RealtimeSocketOptions): RealtimeSocket {
  return io({
    path: '/socket.io',
    auth: options.auth,
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5_000,
  }) as unknown as RealtimeSocket;
}

export interface CreateRealtimeClientOptions {
  /** Defaults to the app's API client. Injected by tests. */
  getTicket?: () => Promise<string>;
  /** Defaults to a real `socket.io-client` socket. Injected by tests. */
  socketFactory?: RealtimeSocketFactory;
  /**
   * Called for a failed ticket fetch or a refused handshake.
   *
   * Never thrown at the caller: the socket connects in the background, and a
   * rejected promise nobody awaits would be an unhandled rejection on every blip.
   */
  onError?: (error: unknown) => void;
}

export interface RealtimeClient {
  /** Subscribes to one event. Returns the unsubscribe function. */
  on<E extends RealtimeEventName>(
    event: E,
    handler: (payload: RealtimePayloads[E]) => void,
  ): () => void;
  /** Called on every status change, and once immediately with the current one. */
  onStatusChange(handler: (status: RealtimeStatus) => void): () => void;
  /**
   * Joins a request's room.
   *
   * Authorised by the server against the REST visibility rule; a refusal is
   * `NOT_FOUND`, the same answer the detail endpoint gives, so the socket is not an
   * existence oracle. A refusal is returned rather than thrown — the detail screen
   * is already showing whatever the user may see.
   */
  subscribeRequest(requestId: string): Promise<SubscribeAck>;
  unsubscribeRequest(requestId: string): Promise<SubscribeAck>;
  readonly status: RealtimeStatus;
  disconnect(): void;
}

export function createRealtimeClient(options: CreateRealtimeClientOptions = {}): RealtimeClient {
  const getTicket = options.getTicket ?? fetchRealtimeTicket;
  const socketFactory = options.socketFactory ?? defaultSocketFactory;
  const statusHandlers = new Set<(status: RealtimeStatus) => void>();

  let status: RealtimeStatus = 'connecting';
  // Set when the ticket request fails, so the handshake refusal that follows is
  // not reported twice: the caller has already been told the real cause.
  let ticketFailed = false;

  function setStatus(next: RealtimeStatus): void {
    if (status === next) return;
    status = next;
    for (const handler of statusHandlers) handler(next);
  }

  const socket = socketFactory({
    auth: (callback) => {
      void getTicket().then(
        (ticket) => {
          ticketFailed = false;
          callback({ ticket });
        },
        (error: unknown) => {
          ticketFailed = true;
          options.onError?.(error);
          // No ticket. The server answers UNAUTHORIZED; socket.io will retry, and
          // the retry asks for a ticket again — which is the recovery path.
          callback({});
        },
      );
    },
  });

  socket.on('connect', () => setStatus('connected'));
  socket.on('disconnect', () => setStatus('disconnected'));
  socket.on('connect_error', (error: unknown) => {
    setStatus('error');
    if (!ticketFailed) options.onError?.(error);
  });

  function emitWithAck(event: string, requestId: string): Promise<SubscribeAck> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ack: SubscribeAck): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ack);
      };

      // A server that never answers (a half-open socket, a lost ack) must not
      // leave the detail screen waiting forever.
      const timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT' }), SUBSCRIBE_TIMEOUT_MS);

      socket.emit(event, { requestId }, (response: unknown) => {
        finish(normaliseAck(response, requestId));
      });
    });
  }

  return {
    get status() {
      return status;
    },

    on(event, handler) {
      const listener = (payload: unknown): void => {
        handler(payload as RealtimePayloads[typeof event]);
      };
      socket.on(event, listener);
      return () => socket.off(event, listener);
    },

    onStatusChange(handler) {
      statusHandlers.add(handler);
      handler(status);
      return () => statusHandlers.delete(handler);
    },

    subscribeRequest(requestId) {
      return emitWithAck(REALTIME_CLIENT_EVENTS.SUBSCRIBE_REQUEST, requestId);
    },

    unsubscribeRequest(requestId) {
      return emitWithAck(REALTIME_CLIENT_EVENTS.UNSUBSCRIBE_REQUEST, requestId);
    },

    disconnect() {
      socket.disconnect();
      setStatus('disconnected');
    },
  };
}

/**
 * Reads the server's ack defensively.
 *
 * The ack crosses a network boundary: a malformed one must become a refusal, not
 * a resolved `ok` and not a thrown exception inside an event callback.
 */
function normaliseAck(response: unknown, requestId: string): SubscribeAck {
  if (typeof response !== 'object' || response === null) {
    return { ok: false, code: 'INTERNAL_ERROR' };
  }

  const ack = response as Record<string, unknown>;

  if (ack['ok'] === true) {
    return {
      ok: true,
      requestId: typeof ack['requestId'] === 'string' ? ack['requestId'] : requestId,
    };
  }

  const code = ack['code'];
  return {
    ok: false,
    code:
      code === 'INVALID_REQUEST' || code === 'NOT_FOUND' || code === 'INTERNAL_ERROR'
        ? code
        : 'INTERNAL_ERROR',
  };
}
