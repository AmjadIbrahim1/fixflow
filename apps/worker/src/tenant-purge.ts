import type { LogFn } from './logger.js';

/**
 * The tenant purge the sweep runs (P10-T3).
 *
 * Deleting an organization is two phases: access ends when the API sets
 * `deleted_at`, and the data goes thirty days later (edgeCases Q17). This is the
 * second phase, and it has one ordering rule that matters more than everything
 * else here:
 *
 *  **Objects first, rows second.** The rows are what *name* the stored files —
 *  an attachment's `storage_key` is the only record of where its bytes live. A
 *  delete that ran before the storage was emptied would leave files that no
 *  query can ever name again, and no cleanup can ever find. So a tenant whose
 *  objects could not be removed is **postponed**, not purged: the next sweep
 *  tries again, and the tenant stays in the database until it succeeds. That is
 *  the safe direction to fail — the opposite one is unrecoverable.
 *
 * Everything is injected, so the whole rule is testable without a container, a
 * queue, or a filesystem.
 */
export interface TenantPurgeStore {
  /** Tenants whose grace window has closed. */
  listExpired: (now: Date) => Promise<string[]>;
  /** Every object key the tenant owns. Runs inside that tenant's context. */
  storageKeys: (tenantId: string) => Promise<string[]>;
  /** Removes one object. Safe to call twice: a missing key is not an error. */
  deleteObject: (key: string) => Promise<void>;
  /** Removes the named tenants, cascading through every table. */
  purge: (tenantIds: readonly string[]) => Promise<string[]>;
}

export interface TenantPurgeOptions {
  store: TenantPurgeStore;
  now?: () => Date;
  log?: LogFn;
  /**
   * Names the rule being applied, for the log line.
   *
   * Two purges run each sweep — a tenant past its deletion grace window, and an
   * expired sandbox (P13-T6) — and they share every line of this code. Without a
   * label an operator sees "purged organizations" twice and cannot tell which
   * rule emptied which tenant.
   */
  label?: string;
}

export interface TenantPurgeResult {
  /** Tenants whose window had closed when the pass started. */
  expired: number;
  /** Object keys deleted in this pass. */
  objects: number;
  /** Tenants whose rows were removed. */
  purged: string[];
  /** Tenants left for the next pass because their objects could not be removed. */
  postponed: string[];
}

export async function runTenantPurge(options: TenantPurgeOptions): Promise<TenantPurgeResult> {
  const now = options.now?.() ?? new Date();
  const label = options.label ?? 'tenant';
  const expired = await options.store.listExpired(now);

  const result: TenantPurgeResult = {
    expired: expired.length,
    objects: 0,
    purged: [],
    postponed: [],
  };
  if (expired.length === 0) return result;

  const ready: string[] = [];
  for (const tenantId of expired) {
    try {
      const keys = await options.store.storageKeys(tenantId);
      for (const key of keys) {
        await options.store.deleteObject(key);
        result.objects += 1;
      }
      ready.push(tenantId);
    } catch (error) {
      result.postponed.push(tenantId);
      options.log?.('tenant purge postponed: storage could not be emptied', {
        tenantId,
        label,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (ready.length === 0) return result;

  result.purged = await options.store.purge(ready);

  if (result.purged.length > 0 || result.objects > 0) {
    options.log?.('purged expired organizations', {
      count: result.purged.length,
      ids: result.purged,
      objects: result.objects,
      label,
      ...(result.postponed.length > 0 ? { postponed: result.postponed } : {}),
    });
  }

  return result;
}
