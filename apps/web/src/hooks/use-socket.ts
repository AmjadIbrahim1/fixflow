import { useEffect, useState, useSyncExternalStore } from 'react';

import { createRealtimeClient, type RealtimeClient, type RealtimeStatus } from '@/lib/socket';

/**
 * One realtime connection per browser tab (P8-T5).
 *
 * The socket is not a per-component resource: every connection burns a one-time
 * ticket and occupies a server-side session, so a second `useSocket()` must join
 * the first rather than open its own. Ownership is therefore module-level with a
 * reference count — the last consumer to unmount disconnects — and the observable
 * state is a tiny external store read with `useSyncExternalStore`, which gives
 * every consumer the same snapshot instead of one listener each.
 *
 * ## What `generation` means
 *
 * It counts **re**connections after the first successful one. Zero means "this is
 * the first connect of this tab", and a positive value means the socket was down
 * at some point. The invalidation hook uses it to refetch everything it cares
 * about, and the bell uses it to show "new updates" — because events published
 * while the socket was down were never delivered and are never replayed (edge
 * Q77): the REST refetch is the recovery, not a replay buffer.
 */

/** The state the UI renders. */
export interface SocketSnapshot {
  status: RealtimeStatus;
  generation: number;
}

const INITIAL: SocketSnapshot = { status: 'connecting', generation: 0 };

let snapshot: SocketSnapshot = INITIAL;
const listeners = new Set<() => void>();

function publish(next: Partial<SocketSnapshot>): void {
  const merged = { ...snapshot, ...next };
  if (merged.status === snapshot.status && merged.generation === snapshot.generation) return;
  snapshot = merged;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): SocketSnapshot {
  return snapshot;
}

/** The real client. A factory so the tests can hand in a fake transport. */
type ClientFactory = () => RealtimeClient;

const defaultFactory: ClientFactory = () => createRealtimeClient();

let factory: ClientFactory = defaultFactory;
let client: RealtimeClient | null = null;
let detachStatus: (() => void) | null = null;
let references = 0;
let hasConnectedOnce = false;

/**
 * Replaces the client factory until the returned restore function is called.
 *
 * A test seam, and the only one: the real client is built by the same
 * `createRealtimeClient` the app uses, so a test with a fake socket exercises the
 * ticket callback, the status machine and the event dispatch — not a mock of them.
 */
export function setRealtimeClientFactory(next: ClientFactory | undefined): () => void {
  const previous = factory;
  factory = next ?? defaultFactory;
  return () => {
    factory = previous;
  };
}

/** Takes a reference, building (and connecting) the client on the first one. */
export function acquireRealtimeClient(): RealtimeClient {
  if (client === null) {
    hasConnectedOnce = false;
    client = factory();
    publish({ status: client.status, generation: 0 });

    detachStatus = client.onStatusChange((status) => {
      if (status !== 'connected') {
        publish({ status });
        return;
      }

      const generation = hasConnectedOnce ? snapshot.generation + 1 : 0;
      hasConnectedOnce = true;
      publish({ status, generation });
    });
  }

  references += 1;
  return client;
}

/** Drops a reference; the last one disconnects and forgets the client. */
export function releaseRealtimeClient(): void {
  references = Math.max(0, references - 1);
  if (references > 0 || client === null) return;

  detachStatus?.();
  detachStatus = null;
  client.disconnect();
  client = null;
  hasConnectedOnce = false;
  publish({ status: 'disconnected', generation: 0 });
}

/**
 * The connection state, for rendering.
 *
 * Safe to call from several components: each one takes its own reference and all
 * of them read the same snapshot.
 */
export function useSocket(): SocketSnapshot {
  useEffect(() => {
    acquireRealtimeClient();
    return () => {
      releaseRealtimeClient();
    };
  }, []);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * The client itself, for subscribing to events.
 *
 * `null` on the first render and on the server, because the connection is opened
 * in an effect: a component must be able to render before a socket exists rather
 * than suspend the whole shell on it.
 */
export function useRealtimeClient(): RealtimeClient | null {
  const [acquired, setAcquired] = useState<RealtimeClient | null>(null);

  useEffect(() => {
    setAcquired(acquireRealtimeClient());
    return () => {
      releaseRealtimeClient();
    };
  }, []);

  return acquired;
}
