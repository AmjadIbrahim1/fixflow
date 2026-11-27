import { Redis } from 'ioredis';

import type { Logger } from 'pino';

/**
 * Opens the Redis connection used for sessions and rate limiting.
 *
 * The tuning here is entirely about *how failure looks*, because Redis is on the
 * critical path of every authenticated request:
 *
 * - `maxRetriesPerRequest: 1` — with the default (20) a command can sit in
 *   retries for tens of seconds. A request that never answers is worse than one
 *   that fails: the caller cannot retry it, and the browser hangs. One retry
 *   absorbs a dropped packet, then the command rejects and the route answers
 *   `503 SESSION_STORE_UNAVAILABLE` / `RATE_LIMIT_UNAVAILABLE`.
 * - `enableOfflineQueue` stays at its default (`true`) so commands issued while
 *   the connection is still being established are buffered rather than rejected.
 *   Combined with the retry limit above, buffering is bounded by the connect
 *   attempt, not by the reconnect loop.
 * - `lazyConnect` stays `false`: the socket opens at boot, so the first user
 *   request does not pay for the handshake — or discover a misconfiguration.
 *
 * Connection errors are logged once per attempt by the `error` listener attached
 * here. Without a listener ioredis emits an unhandled `error` event and the
 * process exits, so this is not optional.
 */
export function createRedisClient(url: string, logger?: Logger): Redis {
  const client = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    // Keep trying forever: Redis may be restarted, and a process that gives up
    // needs an operator to bounce it by hand.
    retryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
  });

  // A missing listener turns a transient blip into a process exit.
  client.on('error', (error: unknown) => {
    logger?.warn({ err: error }, 'redis connection error');
  });

  return client;
}
