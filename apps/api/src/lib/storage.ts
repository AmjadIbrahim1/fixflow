import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Where attachment bytes live (P5-T4, ruling R16).
 *
 * The interface exists so the API never touches a filesystem path or an S3 client
 * directly: the local driver writes under a directory, and the R2 driver (P13)
 * will sign real URLs instead of HMAC ones. Everything above this line is about
 * *permission*; this line is about *bytes*.
 *
 * A **signed URL** is not an authorisation system on its own (floor plan §20.14),
 * which is why the route that hands one out checks who is asking first and only
 * then asks the driver for a short-lived link. The link is the last step, never
 * the guard.
 */
export interface SignedUrl {
  url: string;
  expiresAt: Date;
}

export interface StorageDriver {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /**
   * A time-limited link to the object.
   *
   * `ttlSeconds` is enforced by the driver on redemption, not by the caller — a
   * link that outlives the promise that produced it is a link somebody keeps.
   */
  signedUrl(key: string, ttlSeconds: number): SignedUrl;
}

/**
 * Stores objects in a local directory for development and for the test suite.
 *
 * The URL is an API path with an HMAC of `key.expires`, so it behaves like a
 * presigned link: unguessable, expiring, and verifiable without a session. The
 * signature means a client cannot extend the window by editing the query string.
 */
export class LocalStorageDriver implements StorageDriver {
  private readonly root: string;
  private readonly secret: string;
  private readonly baseUrl: string;
  private readonly now: () => Date;

  constructor(options: { root: string; secret: string; baseUrl: string; now?: () => Date }) {
    this.root = options.root;
    this.secret = options.secret;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.now = options.now ?? (() => new Date());
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const path = join(this.root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await readFile(join(this.root, key));
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(join(this.root, key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await readFile(join(this.root, key));
      return true;
    } catch {
      return false;
    }
  }

  signedUrl(key: string, ttlSeconds: number): SignedUrl {
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000);
    const expires = Math.floor(expiresAt.getTime() / 1000);
    const signature = this.sign(key, expires);

    return {
      url: `${this.baseUrl}/api/v1/uploads/raw/${encodeURIComponent(key)}?expires=${expires}&signature=${signature}`,
      expiresAt,
    };
  }

  /** Verifies a redeemed link: right key, right expiry, right signature. */
  verify(key: string, expires: number, signature: string): boolean {
    if (!Number.isFinite(expires) || expires * 1000 < this.now().getTime()) return false;

    const expected = this.sign(key, expires);
    const given = Buffer.from(signature, 'utf8');
    const wanted = Buffer.from(expected, 'utf8');

    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  private sign(key: string, expires: number): string {
    return createHmac('sha256', this.secret).update(`${key}.${expires}`).digest('hex').slice(0, 32);
  }
}

/** An in-memory driver for tests: no filesystem, no cleanup between suites. */
export class InMemoryStorageDriver implements StorageDriver {
  private readonly objects = new Map<string, Uint8Array>();
  private readonly now: () => Date;

  constructor(options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    this.objects.set(key, bytes);
  }

  async get(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  signedUrl(key: string, ttlSeconds: number): SignedUrl {
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000);
    return { url: `memory://${key}?expires=${expiresAt.getTime()}`, expiresAt };
  }

  /** Test-only inspection. */
  keys(): string[] {
    return [...this.objects.keys()];
  }
}
