import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * Anchors a configured storage directory to the monorepo root.
 *
 * `STORAGE_LOCAL_DIR` is `./uploads`, and a relative path resolves against
 * whatever directory the process was started in. `pnpm -C apps/api dev` and
 * `pnpm -C apps/worker dev` therefore resolved it to two different folders: the
 * worker wrote a queued export where the API would never look, the signature
 * verified, and the mailed link answered 403 with nothing in the logs naming the
 * cause. This walks up from the calling module until it finds the workspace file,
 * so every process agrees on one root no matter where it was launched from.
 *
 * An absolute `dir` is returned untouched: a deployment that mounts a volume
 * says where it is, and this must not second-guess it.
 */
export function resolveStorageRoot(dir: string, moduleUrl: string): string {
  if (isAbsolute(dir)) return dir;

  let current = dirname(fileURLToPath(moduleUrl));
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return resolve(current, dir);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  // No workspace file above this module: fall back to the process directory so a
  // standalone build still behaves the way its operator expects.
  return resolve(dir);
}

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
  signedUrl(key: string, ttlSeconds: number): Promise<SignedUrl>;
  /**
   * Checks a redeemed link, or is absent when something else does the checking.
   *
   * Optional because a driver that hands redemption to an object store (the R2
   * driver in P13) never verifies anything itself: the store refuses an unsigned
   * request before the API sees it. Declaring it here rather than casting to the
   * concrete class means the route asks "can you verify?" of the interface, which
   * is the question it actually has.
   */
  verify?(key: string, expires: number, signature: string): boolean;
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
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  async get(key: string): Promise<Uint8Array | null> {
    // Resolved outside the `try`: a key that escapes the root is a programming
    // error and must not be indistinguishable from "this object does not exist".
    const path = this.pathFor(key);
    try {
      return await readFile(path);
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    const path = this.pathFor(key);
    try {
      await readFile(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Resolves a key inside the storage root, or refuses.
   *
   * Keys are generated by this server today (`tenants/<uuid>/<uuid>`), so this
   * cannot currently be reached with a hostile value — which is exactly why it is
   * worth writing: the next caller that passes a filename through gets containment
   * instead of `../../.env`.
   *
   * Traversal is refused **before** `resolve` and for both separators. `resolve`
   * treats `\` as a separator only on Windows, so on Linux `resolve(root,
   * '..\\escape')` is a file *inside* the root while on Windows the same key
   * escaped it. A containment check whose answer depends on the host is not a
   * containment check: production runs in a Linux container, and the suite that
   * guards this runs on both platforms.
   */
  private pathFor(key: string): string {
    const root = resolve(this.root);

    if (key.split(/[\\/]+/).includes('..')) {
      throw new Error(`storage key escapes the storage root: ${key}`);
    }

    const path = resolve(root, key);
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;

    if (path !== root && !path.startsWith(prefix)) {
      throw new Error(`storage key escapes the storage root: ${key}`);
    }
    return path;
  }

  async signedUrl(key: string, ttlSeconds: number): Promise<SignedUrl> {
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000);
    const expires = Math.floor(expiresAt.getTime() / 1000);
    const signature = this.sign(key, expires);

    return {
      url: `${this.baseUrl}${rawPathFor(key)}/${encodeURIComponent(key)}?expires=${expires}&signature=${signature}`,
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

/**
 * Cloudflare R2 through the S3-compatible API (P13-T4).
 *
 * R2 is the production answer to "the local driver writes to a disk that
 * disappears on the next deploy": the API and the worker are separate services
 * and cannot share a filesystem, but they can share a bucket. The S3 client is
 * injected so the driver is testable without a network and so a local MinIO
 * container can exercise the same code path.
 *
 * `signedUrl` is asynchronous because the AWS presigner is: a SigV4 query string
 * is derived from the request and the credentials, and the interface has to tell
 * the truth about that. The local driver pays the same Promise for a synchronous
 * HMAC, which keeps both implementations one contract.
 */
export interface R2StorageOptions {
  client: S3Client;
  bucket: string;
  now?: () => Date;
  /** Injected by tests and by a MinIO probe; production uses the AWS presigner. */
  presign?: (key: string, expiresInSeconds: number) => Promise<string>;
}

export class R2StorageDriver implements StorageDriver {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly now: () => Date;
  private readonly presign: (key: string, expiresInSeconds: number) => Promise<string>;

  constructor(options: R2StorageOptions) {
    this.client = options.client;
    this.bucket = options.bucket;
    this.now = options.now ?? (() => new Date());
    this.presign =
      options.presign ??
      ((key, expiresInSeconds) =>
        getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
          expiresIn: expiresInSeconds,
        }));
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const contentType = contentTypeFor(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ...(contentType === undefined ? {} : { ContentType: contentType }),
      }),
    );
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (result.Body === undefined) return null;
      return new Uint8Array(await result.Body.transformToByteArray());
    } catch (error) {
      if (isObjectNotFound(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    // S3 delete is idempotent: a missing key is a success, which is the same
    // contract the local driver's `rm({ force: true })` offers.
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (error) {
      if (isObjectNotFound(error)) return false;
      throw error;
    }
  }

  async signedUrl(key: string, ttlSeconds: number): Promise<SignedUrl> {
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000);
    return { url: await this.presign(key, ttlSeconds), expiresAt };
  }
}

/**
 * Best-effort content type for a direct presigned download.
 *
 * The local driver serves attachments through a route that knows the stored
 * content type; an R2 presigned URL is the object itself, so the header comes
 * from the upload. Without it a PNG downloads instead of displaying.
 */
function contentTypeFor(key: string): string | undefined {
  const dot = key.lastIndexOf('.');
  if (dot === -1) return undefined;

  switch (key.slice(dot + 1).toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'pdf':
      return 'application/pdf';
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'txt':
      return 'text/plain; charset=utf-8';
    default:
      return undefined;
  }
}

/** A `404` from S3/Gets are "this object does not exist", not "the bucket is down". */
function isObjectNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    candidate.name === 'NoSuchKey' ||
    candidate.name === 'NotFound' ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

export type StorageDriverConfig =
  | {
      driver: 'local';
      root: string;
      secret: string;
      baseUrl: string;
      now?: () => Date;
    }
  | {
      driver: 'r2';
      accountId: string;
      accessKeyId: string;
      secretAccessKey: string;
      bucket: string;
      now?: () => Date;
      /** Test seam: a MinIO/probe client, or a fake. */
      client?: S3Client;
      presign?: (key: string, expiresInSeconds: number) => Promise<string>;
    };

/**
 * The one place that chooses a storage implementation from configuration.
 *
 * The API and the worker both call this with the same env, so they cannot end up
 * on different backends — which used to be possible when each constructed its own
 * local driver and resolved `./uploads` against a different working directory.
 */
export function createStorageDriver(config: StorageDriverConfig): StorageDriver {
  if (config.driver === 'local') {
    return new LocalStorageDriver({
      root: config.root,
      secret: config.secret,
      baseUrl: config.baseUrl,
      ...(config.now === undefined ? {} : { now: config.now }),
    });
  }

  const client =
    config.client ??
    new S3Client({
      // R2 ignores the region but requires a value; `auto` is its documented one.
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });

  return new R2StorageDriver({
    client,
    bucket: config.bucket,
    ...(config.now === undefined ? {} : { now: config.now }),
    ...(config.presign === undefined ? {} : { presign: config.presign }),
  });
}

/**
 * The route that redeems a signed link, chosen by the key's own namespace.
 *
 * Both routes exist because they serve different content: an attachment is streamed
 * as opaque bytes, an export as `text/csv` with a filename. A driver that always
 * signed `/uploads/raw/` would send an export link to the attachment route, where
 * the key guard refuses it — a link that verifies and still 400s is the kind of
 * defect that is found by a person clicking, ten minutes after an email.
 */
function rawPathFor(key: string): string {
  return key.startsWith('exports/') ? '/api/v1/exports/raw' : '/api/v1/uploads/raw';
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

  async signedUrl(key: string, ttlSeconds: number): Promise<SignedUrl> {
    const expiresAt = new Date(this.now().getTime() + ttlSeconds * 1000);
    // `memory://` mirrors the disk driver's route choice, so a test that reads the
    // URL still learns which route would serve it.
    return { url: `memory://${rawPathFor(key)}/${key}?expires=${expiresAt.getTime()}`, expiresAt };
  }

  /** Test-only inspection. */
  keys(): string[] {
    return [...this.objects.keys()];
  }
}
