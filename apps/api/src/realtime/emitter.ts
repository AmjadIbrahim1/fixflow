import type { RealtimeSignal } from '@fixflow/shared';

/**
 * The port through which non-socket code publishes realtime events (P8-T4).
 *
 * Services do not know what a socket is. They take this interface and hand it a
 * signal; the socket server decides the rooms and the wire format from
 * `@fixflow/shared`, and a test can pass a recorder instead of a server.
 *
 * Two rules every implementation must honour:
 *
 *  1. **Publish after commit.** A signal describes a row that now exists. Emitting
 *     from inside the transaction means a subscriber can refetch, miss the row and
 *     show nothing, and then the transaction rolls back — a notification that
 *     never happened. The one exception is a signal that is itself a hint, like
 *     `request.updated`; even then, publishing after commit is the only story
 *     that stays true.
 *  2. **Never throw into the caller's path.** The write already succeeded; a dead
 *     socket broker must not turn a saved request into a 500. Implementations log
 *     and swallow, because realtime is a cache-invalidation hint, never state.
 */
export interface RealtimeEmitter {
  /**
   * Publishes one signal to its audience. Synchronous by design: callers fire it
   * from a post-commit tail where awaiting would only add a failure mode.
   */
  publish(signal: RealtimeSignal): void;

  /**
   * Drops every connection held by one person and tells them why.
   *
   * Called when the session is revoked (sign-out everywhere, password change) or a
   * membership is removed (edge Q20/Q28). The socket is a second door into the
   * tenant — leaving it open after the cookie stops working would keep a removed
   * member listening to the request feed.
   */
  evictUser(userId: string): void;
}

/** The emitter a process without sockets uses. Keeps call sites unconditional. */
export const noopRealtimeEmitter: RealtimeEmitter = {
  publish() {
    // Nothing to do: this process does not hold connections.
  },
  evictUser() {
    // Nothing to do: this process does not hold connections.
  },
};

/**
 * An emitter that records what it was asked to publish.
 *
 * Used by integration tests to assert *what* a service emitted without standing up
 * a socket. It deliberately does not dedupe or filter: the audience rule is tested
 * in `@fixflow/shared`, and the delivery rule is tested through a real client.
 */
export class RecordingRealtimeEmitter implements RealtimeEmitter {
  readonly published: RealtimeSignal[] = [];
  readonly evicted: string[] = [];

  publish(signal: RealtimeSignal): void {
    this.published.push(signal);
  }

  evictUser(userId: string): void {
    this.evicted.push(userId);
  }
}
