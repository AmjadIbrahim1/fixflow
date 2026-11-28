import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { LocalStorageDriver } from './storage.js';

/**
 * The local storage driver (P5-T4).
 *
 * Its job is small and its failure mode is not: a signed link that can be edited
 * to extend the expiry, or that stays valid after it should not, would make every
 * "short-lived URL" claim in the API untrue. These tests redeem links rather than
 * inspecting their shape.
 */
describe('LocalStorageDriver', () => {
  let root: string;
  let now: Date;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'fixflow-storage-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function driver(): LocalStorageDriver {
    return new LocalStorageDriver({
      root,
      secret: 'test-storage-secret',
      baseUrl: 'https://api.fixflow.test',
      now: () => now,
    });
  }

  it('writes, reads, and deletes an object', async () => {
    now = new Date('2026-11-28T10:00:00.000Z');
    const storage = driver();
    const bytes = new Uint8Array([1, 2, 3, 4]);

    await storage.put('tenants/a/one', bytes);
    expect(await storage.exists('tenants/a/one')).toBe(true);
    expect(Array.from((await storage.get('tenants/a/one')) ?? [])).toEqual([1, 2, 3, 4]);

    await storage.delete('tenants/a/one');
    expect(await storage.get('tenants/a/one')).toBeNull();
  });

  it('redeems a fresh link and refuses an expired one', () => {
    now = new Date('2026-11-28T10:00:00.000Z');
    const storage = driver();

    const signed = storage.signedUrl('tenants/a/two', 300);
    const expires = Number(new URL(signed.url).searchParams.get('expires'));
    const signature = new URL(signed.url).searchParams.get('signature') ?? '';

    expect(storage.verify('tenants/a/two', expires, signature)).toBe(true);

    // Five minutes and one second later the same link is dead.
    now = new Date(now.getTime() + 301_000);
    expect(storage.verify('tenants/a/two', expires, signature)).toBe(false);
  });

  it('refuses a link whose signature was tampered with, or whose key moved', () => {
    now = new Date('2026-11-28T10:00:00.000Z');
    const storage = driver();

    const signed = storage.signedUrl('tenants/a/three', 300);
    const expires = Number(new URL(signed.url).searchParams.get('expires'));
    const signature = new URL(signed.url).searchParams.get('signature') ?? '';

    // A client cannot extend the window by editing `expires`, and cannot point a
    // valid signature at another tenant's object.
    expect(storage.verify('tenants/a/three', expires + 600, signature)).toBe(false);
    expect(storage.verify('tenants/b/three', expires, signature)).toBe(false);
    expect(storage.verify('tenants/a/three', expires, 'x'.repeat(signature.length))).toBe(false);
  });
});
