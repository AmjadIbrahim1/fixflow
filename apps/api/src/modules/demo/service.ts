import {
  createSandboxTenant,
  SANDBOX_REQUEST_QUOTA,
  SANDBOX_TTL_MS,
  type SandboxCredentials,
} from '@fixflow/db/sandbox';
import { AppError } from '@fixflow/shared';

import type { RateLimiter } from '../../lib/rate-limiter.js';
import type { Database } from '@fixflow/db';

/**
 * The sandbox demo (P13-T6 / edge Q99-Q100).
 *
 * A demo deployment has one thing a portfolio app cannot afford to lose: a
 * stranger's first click has to work. A shared tenant fails that the first time
 * someone deletes the request the tour points at, so this service hands each
 * visitor a tenant of their own that expires on its own.
 *
 * The service is deliberately thin. It owns three decisions — is the mode on, may
 * this address start another sandbox, and how long does it live — and delegates
 * the tenant's shape to `@fixflow/db/sandbox`, which the database suite proves
 * against a real PostgreSQL.
 */
export interface SandboxServiceOptions {
  db: Database;
  /** `DEMO_MODE`. Off means the routes answer `404` as if they did not exist. */
  enabled: boolean;
  /**
   * How many sandboxes one address may start (edge Q100).
   *
   * A budget per hour, keyed by address, because the abuse this stops is a
   * script filling the database with tenants, not a person clicking twice.
   */
  limiter?: RateLimiter | undefined;
  ttlMs?: number;
  requestQuota?: number;
  now?: () => Date;
}

export class SandboxService {
  private readonly db: Database;
  private readonly enabled: boolean;
  private readonly limiter: RateLimiter | undefined;
  private readonly ttlMs: number;
  private readonly requestQuota: number;
  private readonly now: () => Date;

  constructor(options: SandboxServiceOptions) {
    this.db = options.db;
    this.enabled = options.enabled;
    this.limiter = options.limiter;
    this.ttlMs = options.ttlMs ?? SANDBOX_TTL_MS;
    this.requestQuota = options.requestQuota ?? SANDBOX_REQUEST_QUOTA;
    this.now = options.now ?? (() => new Date());
  }

  /** Whether the deployment serves the demo at all. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Creates a sandbox and returns the credentials for **one** login.
   *
   * `attemptKey` is the caller's address. It is the only identity available: the
   * endpoint is public by design, because a visitor by definition has no account.
   */
  async create(attemptKey: string): Promise<SandboxCredentials> {
    if (!this.enabled) {
      // `404` rather than `403`: a deployment that does not run a demo should
      // look exactly like one that never implemented it.
      throw AppError.fromCode('NOT_FOUND', 'The demo is not available on this server.');
    }

    if (this.limiter !== undefined) {
      await this.limiter.consume(`sandbox-create|${attemptKey}`);
    }

    return createSandboxTenant(this.db, {
      now: this.now(),
      ttlMs: this.ttlMs,
      requestQuota: this.requestQuota,
    });
  }
}
