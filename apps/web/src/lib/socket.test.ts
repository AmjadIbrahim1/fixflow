import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { ApiError } from './api';
import { createRealtimeClient } from './socket';

import type { RealtimeSocket, RealtimeSocketOptions, RealtimeStatus } from './socket';

/**
 * A socket that does nothing until the test says so.
 *
 * The real client owns a manager, a transport and an engine; none of that is
 * interesting here. What is interesting is *when* the auth callback runs, what it
 * hands the handshake, and how the module reacts to the server's events and acks —
 * all of which is observable through this fake.
 */
class FakeSocket implements RealtimeSocket {
  connected = false;
  readonly emitted: Array<{ event: string; payload: unknown }> = [];
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  pendingAcks: Array<(response: unknown) => void> = [];
  disconnected = false;

  on(event: string, listener: (...args: unknown[]) => void): void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
  }

  off(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, payload: unknown, ack?: (response: unknown) => void): void {
    this.emitted.push({ event, payload });
    if (ack) this.pendingAcks.push(ack);
  }

  disconnect(): void {
    this.disconnected = true;
    this.connected = false;
    this.fire('disconnect', 'io client disconnect');
  }

  /** Delivers a server event to registered listeners. */
  fire(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  /** Answers the oldest unanswered subscribe/unsubscribe. */
  answerAck(response: unknown): void {
    const ack = this.pendingAcks.shift();
    if (!ack) throw new Error('no pending ack');
    ack(response);
  }
}

interface Harness {
  client: ReturnType<typeof createRealtimeClient>;
  socket: FakeSocket;
  options: RealtimeSocketOptions;
  onError: ReturnType<typeof vi.fn>;
}

/** Builds the client with a captured factory so a test can invoke `auth` itself. */
function harness(responses: string[] | Error): Harness {
  const socket = new FakeSocket();
  let options: RealtimeSocketOptions | undefined;
  const onError = vi.fn();

  const getTicket =
    responses instanceof Error
      ? vi.fn().mockRejectedValue(responses)
      : vi.fn().mockImplementation(() => {
          const next = responses.shift();
          return next === undefined
            ? Promise.reject(new Error('no ticket left'))
            : Promise.resolve(next);
        });

  const client = createRealtimeClient({
    getTicket,
    socketFactory: (socketOptions) => {
      options = socketOptions;
      return socket;
    },
    onError,
  });

  if (!options) throw new Error('socket factory was not called');
  return { client, socket, options, onError };
}

/** Runs the handshake auth callback the socket.io client would run. */
function handshake(options: RealtimeSocketOptions): Promise<{ ticket?: string }> {
  return new Promise((resolve) => {
    options.auth((data) => resolve(data));
  });
}

describe('createRealtimeClient', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fetches a fresh ticket for every connection attempt', async () => {
    const h = harness(['ticket-1', 'ticket-2']);

    // Two attempts = the initial connect and one reconnect. Socket.IO calls `auth`
    // before each, so the second attempt must not reuse the burned first ticket.
    await expect(handshake(h.options)).resolves.toEqual({ ticket: 'ticket-1' });
    await expect(handshake(h.options)).resolves.toEqual({ ticket: 'ticket-2' });
  });

  it('hands the handshake no ticket when the ticket request fails, and reports it once', async () => {
    const failure = new ApiError('NETWORK_ERROR', 0, 'Could not reach the server');
    const h = harness(failure);

    await expect(handshake(h.options)).resolves.toEqual({});

    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledWith(failure);

    // The refusal that follows is the same failure surfacing again; reporting it
    // twice would show two errors for one cause.
    h.socket.fire('connect_error', new Error('UNAUTHORIZED'));
    expect(h.onError).toHaveBeenCalledTimes(1);
  });

  it('reports a refused handshake when the ticket itself was fine', () => {
    const h = harness(['ticket-1']);
    const refusal = new Error('UNAUTHORIZED');

    h.socket.fire('connect_error', refusal);

    expect(h.onError).toHaveBeenCalledWith(refusal);
    expect(h.client.status).toBe('error');
  });

  it('tracks the connection state and tells new subscribers where it stands', () => {
    const h = harness(['ticket-1']);
    const seen: RealtimeStatus[] = [];
    const unsubscribe = h.client.onStatusChange((status) => seen.push(status));

    h.socket.connected = true;
    h.socket.fire('connect');
    h.socket.connected = false;
    h.socket.fire('disconnect', 'transport close');

    expect(seen).toEqual(['connecting', 'connected', 'disconnected']);
    expect(h.client.status).toBe('disconnected');

    unsubscribe();
    h.socket.fire('connect');
    expect(seen).toHaveLength(3);
  });

  it('forwards an event payload to the handler and stops after unsubscribe', () => {
    const h = harness(['ticket-1']);
    const received: unknown[] = [];
    const unsubscribe = h.client.on('comment.created', (payload) => received.push(payload));

    const payload = {
      tenantId: 'tenant-1',
      requestId: 'request-1',
      commentId: 'comment-1',
      visibility: 'public',
      requesterMemberId: 'member-1',
    };
    h.socket.fire('comment.created', payload);

    expect(received).toEqual([payload]);

    unsubscribe();
    h.socket.fire('comment.created', payload);
    expect(received).toHaveLength(1);
  });

  it('subscribes a request room and resolves with the server ack', async () => {
    const h = harness(['ticket-1']);

    const result = h.client.subscribeRequest('request-1');
    expect(h.socket.emitted[0]).toEqual({
      event: 'request.subscribe',
      payload: { requestId: 'request-1' },
    });

    h.socket.answerAck({ ok: false, code: 'NOT_FOUND' });

    // A refusal is a value, not an exception: the detail screen is already showing
    // what the user may see, and a neighbour's request must look absent.
    await expect(result).resolves.toEqual({ ok: false, code: 'NOT_FOUND' });
  });

  it('resolves a successful subscribe with the request id', async () => {
    const h = harness(['ticket-1']);

    const result = h.client.subscribeRequest('request-9');
    h.socket.answerAck({ ok: true, requestId: 'request-9' });

    await expect(result).resolves.toEqual({ ok: true, requestId: 'request-9' });
  });

  it('treats a malformed ack as an internal error', async () => {
    const h = harness(['ticket-1']);

    const result = h.client.unsubscribeRequest('request-1');
    h.socket.answerAck('nonsense');

    await expect(result).resolves.toEqual({ ok: false, code: 'INTERNAL_ERROR' });
  });

  it('gives up on an ack the server never sends', async () => {
    vi.useFakeTimers();
    const h = harness(['ticket-1']);

    const result = h.client.subscribeRequest('request-1');
    await vi.advanceTimersByTimeAsync(8_000);

    await expect(result).resolves.toEqual({ ok: false, code: 'TIMEOUT' });
  });

  it('disconnects the underlying socket and says so', () => {
    const h = harness(['ticket-1']);
    h.socket.connected = true;
    h.socket.fire('connect');

    h.client.disconnect();

    expect(h.socket.disconnected).toBe(true);
    expect(h.client.status).toBe('disconnected');
  });
});
