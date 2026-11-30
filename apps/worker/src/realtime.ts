import { realtimeAudience, realtimeWireEvent, type RealtimeSignal } from '@fixflow/shared';
import { Emitter } from '@socket.io/redis-emitter';

import type { LogFn } from './logger.js';

/**
 * The worker's half of the realtime channel (P8-T4).
 *
 * The SLA scan runs here, in a different process from the Socket.IO server, so a
 * breach has to cross a process boundary before staff can see it. `socket.io`
 * solves that with a Redis broadcast: the API's Redis adapter subscribes to
 * `socket.io#/#`, and anything that publishes a correctly encoded packet to that
 * channel reaches every connected socket in exactly the rooms the packet names.
 *
 * `@socket.io/redis-emitter` is the write-only side of that protocol. Three
 * details make it interoperate with `@socket.io/redis-adapter` and all three are
 * defaults rather than configuration on our side — kept explicit here because
 * they are the things that break silently if either library changes:
 *
 *  - the key prefix is `socket.io`, which is the adapter's default too;
 *  - the default namespace is `/`, the one the client connects to;
 *  - the payload is `notepack.io` MessagePack, which is the adapter's default
 *    parser. A JSON parser on one side and MessagePack on the other is a
 *    channel that publishes happily and delivers nothing.
 *
 * The worker never holds sockets, so it has nothing to disconnect: eviction stays
 * an API-only operation. Spreading it here would be a second place that decides
 * what "removed" means.
 */
export interface RealtimePublisher {
  /** Publishes one signal to the rooms the shared audience rule names. */
  publish(signal: RealtimeSignal): void;
}

export interface CreateRealtimePublisherOptions {
  /**
   * The Redis client the emitter publishes on.
   *
   * Passed in rather than created here so the worker keeps one connection: the
   * queue client already exists, is already error-handled, and is already awaited
   * on shutdown.
   */
  redis: { publish(channel: string, message: string): unknown };
  log: LogFn;
}

export function createRealtimePublisher(
  options: CreateRealtimePublisherOptions,
): RealtimePublisher {
  const io = new Emitter(options.redis);

  return {
    publish(signal) {
      try {
        const { event, payload } = realtimeWireEvent(signal);
        // One publish, every room: the adapter resolves the union on the API
        // side, so a socket in two of them still receives the event once.
        io.to(realtimeAudience(signal)).emit(event, payload);
      } catch (error) {
        // The escalation row is already committed. A broken broker must not make
        // a successful catch-up look like a failed scan — the next scan would
        // find nothing to re-announce, so this line is the operator's only trace.
        options.log('realtime publish failed', {
          error: error instanceof Error ? error.message : String(error),
          type: signal.type,
          tenantId: signal.tenantId,
        });
      }
    },
  };
}
