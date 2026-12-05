import { describe, expect, it, vi } from 'vitest';

import { runTenantPurge, type TenantPurgeStore } from './tenant-purge.js';

/**
 * The tenant purge (P10-T3).
 *
 * The cases below are the rule, not the plumbing: a tenant's objects go before
 * its rows, and a tenant whose objects cannot be removed is left in the database
 * for the next pass. Getting that order wrong is unrecoverable — the rows are the
 * only index of where the bytes live.
 */
const NOW = new Date('2026-12-03T09:00:00.000Z');

function store(overrides: Partial<TenantPurgeStore> = {}): TenantPurgeStore {
  return {
    listExpired: async () => [],
    storageKeys: async () => [],
    deleteObject: async () => undefined,
    purge: async (ids) => [...ids],
    ...overrides,
  };
}

describe('tenant purge', () => {
  it('does nothing when no window has closed', async () => {
    const purge = vi.fn(async () => [] as string[]);
    const result = await runTenantPurge({ store: store({ purge }), now: () => NOW });

    expect(result).toEqual({ expired: 0, objects: 0, purged: [], postponed: [] });
    expect(purge).not.toHaveBeenCalled();
  });

  it('removes the tenant\\u2019s objects and then its rows', async () => {
    // The order is the assertion: a delete that ran first would leave these keys
    // in storage with nothing left to name them.
    const calls: string[] = [];
    const result = await runTenantPurge({
      store: store({
        listExpired: async () => ['tenant-a'],
        storageKeys: async (tenantId) => {
          calls.push(`keys:${tenantId}`);
          return ['tenants/a/one.jpg', 'tenants/a/two.jpg'];
        },
        deleteObject: async (key) => {
          calls.push(`delete:${key}`);
        },
        purge: async (ids) => {
          calls.push(`purge:${ids.join(',')}`);
          return [...ids];
        },
      }),
      now: () => NOW,
    });

    expect(calls).toEqual([
      'keys:tenant-a',
      'delete:tenants/a/one.jpg',
      'delete:tenants/a/two.jpg',
      'purge:tenant-a',
    ]);
    expect(result).toEqual({ expired: 1, objects: 2, purged: ['tenant-a'], postponed: [] });
  });

  it('postpones a tenant whose storage could not be emptied', async () => {
    // Two tenants are due; the first one's storage refuses. Only the second may be
    // removed — the first keeps its rows, so the next sweep can still name its
    // objects and finish the job.
    const purge = vi.fn(async (ids: readonly string[]) => [...ids]);
    const result = await runTenantPurge({
      store: store({
        listExpired: async () => ['tenant-broken', 'tenant-ok'],
        storageKeys: async (tenantId) => {
          if (tenantId === 'tenant-broken') throw new Error('storage offline');
          return [];
        },
        purge,
      }),
      now: () => NOW,
    });

    expect(purge).toHaveBeenCalledWith(['tenant-ok']);
    expect(result.purged).toEqual(['tenant-ok']);
    expect(result.postponed).toEqual(['tenant-broken']);
  });

  it('touches no rows when every tenant\\u2019s storage is unreachable', async () => {
    const purge = vi.fn(async () => [] as string[]);
    const result = await runTenantPurge({
      store: store({
        listExpired: async () => ['tenant-a'],
        storageKeys: async () => {
          throw new Error('storage offline');
        },
        purge,
      }),
      now: () => NOW,
    });

    expect(purge).not.toHaveBeenCalled();
    expect(result).toEqual({ expired: 1, objects: 0, purged: [], postponed: ['tenant-a'] });
  });

  it('names the rule in the log, because two purges run each sweep', async () => {
    // The deletion grace window (P10-T3) and an expired sandbox (P13-T6) share
    // this code; without the label an operator cannot tell which one emptied a
    // tenant, and the sandbox runs unattended every five minutes.
    const log = vi.fn();
    await runTenantPurge({
      store: store({ listExpired: async () => ['sandbox-1'], purge: async (ids) => [...ids] }),
      now: () => NOW,
      log,
      label: 'sandbox',
    });

    const purgedLine = log.mock.calls.find(
      ([message]) => message === 'purged expired organizations',
    );
    expect(purgedLine?.[1]).toMatchObject({ ids: ['sandbox-1'], label: 'sandbox' });
  });
});
