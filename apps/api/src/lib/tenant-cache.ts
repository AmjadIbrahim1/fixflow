/**
 * The tenant-scoped read cache (P9-T1).
 *
 * A dashboard is expensive to compute and cheap to remember: six aggregates over
 * three tables, called every time somebody opens the page. The cache is
 * deliberately tiny and deliberately **not** an abstraction over Redis — it is the
 * one behaviour a cached report needs, stated once.
 *
 * Three rules, each with a reason:
 *
 *  1. **The tenant is the first key segment** (edge Q30). A key that a second
 *     tenant could name is a cross-tenant leak waiting for a typo, so every key
 *     from here starts with `cache:<tenantId>:` and the helper is the only place
 *     that builds one.
 *  2. **Invalidation is a generation counter, not a key scan.** A write bumps
 *     `cache:<tenantId>:generation`; the next read derives a new key and computes
 *     once. That is one `INCR` per write instead of enumerating keys, and it can
 *     never leave a stale variant behind.
 *  3. **Redis being down degrades to computing.** Reads must keep working during a
 *     cache outage (edge Q79): a dashboard that answers 500 while PostgreSQL is
 *     healthy is a worse dashboard than a slow one. `touch` never throws for the
 *     same reason — the write it follows has already committed.
 *
 * The TTL is the second line of defence. Invalidation is precise, but a missed
 * call site must cost at most one window of staleness, not "until the process
 * restarts".
 */
export const DEFAULT_TENANT_CACHE_TTL_SECONDS = 60;

/** A generation counter that outlives every report; 30 days is plenty. */
export const DEFAULT_GENERATION_TTL_SECONDS = 30 * 86_400;

/** The slice of Redis this cache uses. `FakeRedis` implements the same shape. */
export interface CacheRedisClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, ttlSeconds: number): Promise<number>;
}

export interface TenantCacheOptions {
  /** How long one computed value is served. Defaults to 60 seconds. */
  ttlSeconds?: number;
  generationTtlSeconds?: number;
  /** Reported, never thrown: a cache failure must not become the request's failure. */
  onError?: (error: unknown) => void;
}

/**
 * The only place a cache key is built: `<tenant>`, the resource, then the
 * generation. Keeping it a function means a test — and a reviewer — can see the
 * tenant prefix instead of trusting a template string in six call sites.
 */
export function tenantCacheKey(tenantId: string, resource: string, generation: string): string {
  return `cache:${tenantId}:${resource}:${generation}`;
}

/** The per-tenant generation counter that invalidates every resource at once. */
export function tenantGenerationKey(tenantId: string): string {
  return `cache:${tenantId}:generation`;
}

export class TenantCache {
  private readonly redis: CacheRedisClient;
  private readonly ttlSeconds: number;
  private readonly generationTtlSeconds: number;
  private readonly onError: (error: unknown) => void;

  constructor(redis: CacheRedisClient, options: TenantCacheOptions = {}) {
    this.redis = redis;
    this.ttlSeconds = options.ttlSeconds ?? DEFAULT_TENANT_CACHE_TTL_SECONDS;
    this.generationTtlSeconds = options.generationTtlSeconds ?? DEFAULT_GENERATION_TTL_SECONDS;
    this.onError = options.onError ?? (() => undefined);
  }

  /**
   * Serves the remembered value, or computes and stores it.
   *
   * `produce` errors propagate: a failed computation is the caller's answer to
   * give, and caching must not turn it into a silent empty result.
   */
  async remember<T>(tenantId: string, resource: string, produce: () => Promise<T>): Promise<T> {
    const generation = await this.generation(tenantId);
    if (generation === null) return produce();

    const key = tenantCacheKey(tenantId, resource, generation);

    try {
      const cached = await this.redis.get(key);
      if (cached !== null) return JSON.parse(cached) as T;
    } catch (error) {
      // A corrupt or unreadable entry is not a reason to fail the request.
      this.onError(error);
      return produce();
    }

    const value = await produce();

    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', this.ttlSeconds);
    } catch (error) {
      this.onError(error);
    }

    return value;
  }

  /**
   * Invalidates every cached resource for one tenant.
   *
   * Called after a committed write that changes what a report counts. Best-effort
   * by design: the mutation succeeded, and the TTL bounds the damage to one window.
   */
  async touch(tenantId: string): Promise<void> {
    try {
      await this.redis.incr(tenantGenerationKey(tenantId));
      await this.redis.expire(tenantGenerationKey(tenantId), this.generationTtlSeconds);
    } catch (error) {
      this.onError(error);
    }
  }

  /** The current generation, or `null` when Redis cannot answer. */
  private async generation(tenantId: string): Promise<string | null> {
    try {
      return (await this.redis.get(tenantGenerationKey(tenantId))) ?? '0';
    } catch (error) {
      this.onError(error);
      return null;
    }
  }
}
