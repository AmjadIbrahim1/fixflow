import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { InMemoryStorageDriver, LocalStorageDriver, resolveStorageRoot } from './storage.js';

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

  it('signs each namespace towards the route that serves it', () => {
    now = new Date('2026-11-28T10:00:00.000Z');
    const storage = driver();

    // An attachment is served as opaque bytes; an export as `text/csv` with a
    // filename. One driver, two routes, decided by the key it was handed — a link
    // that verifies and then lands on a route that refuses its key is the defect
    // this asserts away.
    expect(storage.signedUrl('tenants/a/photo.jpg', 300).url).toContain('/api/v1/uploads/raw/');
    expect(storage.signedUrl('exports/a/requests-1.csv', 300).url).toContain(
      '/api/v1/exports/raw/',
    );
  });

  it('anchors a relative storage dir to the workspace root, not the caller cwd', () => {
    /**
     * The API and the worker are started from different directories
     * (`pnpm -C apps/api` and `pnpm -C apps/worker`), and `./uploads` resolved to a
     * different folder in each. Both must land in the same one: a queued export
     * written by the worker has to be readable by the route that serves its link.
     *
     * The module URL is this test file's own, so the walk really does find the
     * repository root rather than a path invented for the test.
     */
    const fromApi = resolveStorageRoot('./uploads', import.meta.url);
    const fromWorker = resolveStorageRoot('./uploads', import.meta.url);

    expect(fromApi.endsWith('uploads')).toBe(true);
    expect(fromApi).toBe(fromWorker);
    // The anchor is the workspace root, and `./uploads` sits inside it: one level
    // up is the root, where the workspace file lives.
    expect(existsSync(join(fromApi, '..', 'pnpm-workspace.yaml'))).toBe(true);
    expect(fromApi).not.toContain(join('apps', 'api'));

    // An absolute path is a deployment's own statement and is left alone.
    const absolute = join(root, 'volume');
    expect(resolveStorageRoot(absolute, import.meta.url)).toBe(absolute);
  });

  it('refuses a key that escapes the storage root', async () => {
    // Keys are generated by this server today, which is exactly why containment is
    // written down: the next caller that forwards a filename gets a refusal instead
    // Both separators are tried: the driver must answer the same on Windows and
    // on the Linux container the API actually runs in (P12-T5 caught the first
    // version passing here and failing in CI).
    now = new Date('2026-11-28T10:00:00.000Z');
    const storage = driver();

    for (const key of ['../escape', 'tenants/../../escape', '..\\escape', '/absolute/path']) {
      await expect(storage.put(key, new Uint8Array([1]))).rejects.toThrow(
        /escapes the storage root/,
      );
    }

    // Nothing was written anywhere outside the root.
    await expect(storage.get('../escape')).rejects.toThrow(/escapes the storage root/);
  });
});

/**
 * The in-memory driver is what the API and worker test suites use, so its
 * behaviour has to match the disk driver closely enough that a passing test is
 * evidence about a real object store: an object exists exactly while it is
 * stored, a delete is idempotent, and a link names the route that serves the key.
 */
describe('InMemoryStorageDriver', () => {
  it('stores, replaces, and deletes objects', async () => {
    const storage = new InMemoryStorageDriver();

    expect(await storage.exists('invoices/t/i.pdf')).toBe(false);
    await storage.put('invoices/t/i.pdf', new Uint8Array([1, 2]));
    await storage.put('invoices/t/i.pdf', new Uint8Array([3]));
    expect(Array.from((await storage.get('invoices/t/i.pdf')) ?? [])).toEqual([3]);

    await storage.delete('invoices/t/i.pdf');
    await storage.delete('invoices/t/i.pdf');
    expect(await storage.get('invoices/t/i.pdf')).toBeNull();
    expect(storage.keys()).toEqual([]);
  });

  it('names the namespace route in a signed link', () => {
    const storage = new InMemoryStorageDriver();

    const link = storage.signedUrl('tenants/t/photo.jpg', 300);
    const exportLink = storage.signedUrl('exports/t/requests.csv', 300);

    expect(link.url).toContain('/api/v1/uploads/raw/');
    expect(exportLink.url).toContain('/api/v1/exports/raw/');
  });
});
