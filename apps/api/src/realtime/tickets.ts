import { randomBytes } from 'node:crypto';

import type { PermissionKey } from '@fixflow/shared';

/**
 * Realtime authentication tickets (R14).
 *
 * A Socket.IO connection cannot present the session cookie: the socket is opened
 * against the API origin, and in a cross-site deployment the browser does not
 * send a `SameSite=Lax` cookie there — the same problem the `/api` proxy solves
 * for HTTP. The ticket is the solution: the browser asks the *first-party* REST
 * endpoint for a short-lived, single-use token, and presents it in the socket
 * handshake.
 *
 * Four properties matter, and each is why the implementation looks the way it
 * does:
 *
 *  1. **Single use.** `GETDEL` consumes the key in the same round-trip that reads
 *     it, so two connections cannot race for one ticket. A read-then-delete pair
 *     would leave a window in which a leaked ticket works twice.
 *  2. **Short-lived.** Sixty seconds is long enough for a page load and short
 *     enough that a ticket lifted from a log, a proxy or a shared machine is
 *     almost certainly dead by the time it is used.
 *  3. **Opaque.** The ticket is 32 random bytes; the claims live server-side. A
 *     client cannot read or mint authority from it, and the claims never travel
 *     in a URL.
 *  4. **The claims are the session's.** They are written by the route from the
 *     tenant context `requireTenant` resolved — never from the request body, so
 *     "connect as another tenant" has no input to exploit.
 */

/** The slice of Redis this module needs, declared structurally for tests. */
export interface TicketRedisClient {
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
}

/** What a ticket is worth. Only the server sees this. */
export interface RealtimeTicketClaims {
  userId: string;
  tenantId: string;
  membershipId: string;
  /** The session the ticket was minted from; redemption requires it still live. */
  sessionId: string;
  /** Resolved with the membership, so the socket's staff room matches REST. */
  permissions: readonly PermissionKey[];
}

export interface RealtimeTicket {
  ticket: string;
  expiresAt: string;
}

export interface RealtimeTicketStoreOptions {
  /** Default 60 s. Long enough for a page load; short enough to be useless later. */
  ttlSeconds?: number;
  now?: () => Date;
  generateId?: () => string;
}

const TICKET_PREFIX = 'rt:ticket:';
export const REALTIME_TICKET_TTL_SECONDS = 60;

function createRealtimeTicketId(): string {
  return randomBytes(32).toString('base64url');
}

export class RealtimeTicketStore {
  private readonly ttlSeconds: number;
  private readonly now: () => Date;
  private readonly generateId: () => string;

  constructor(
    private readonly redis: TicketRedisClient,
    options: RealtimeTicketStoreOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? REALTIME_TICKET_TTL_SECONDS;
    this.now = options.now ?? (() => new Date());
    this.generateId = options.generateId ?? createRealtimeTicketId;
  }

  async issue(claims: RealtimeTicketClaims): Promise<RealtimeTicket> {
    const ticket = this.generateId();
    const expiresAt = new Date(this.now().getTime() + this.ttlSeconds * 1_000);

    await this.redis.set(ticketKey(ticket), JSON.stringify(claims), 'EX', this.ttlSeconds);

    return { ticket, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Redeems a ticket, returning its claims exactly once.
   *
   * A missing key, an expired key, a reused key and an unparseable value all
   * answer `null`. They are the same answer on purpose: the handshake only needs
   * "this ticket buys nothing", and distinguishing the cases would tell a prober
   * whether a ticket ever existed.
   */
  async consume(ticket: string): Promise<RealtimeTicketClaims | null> {
    if (ticket === '' || ticket.length > 256) return null;

    const raw = await this.redis.getdel(ticketKey(ticket));
    if (raw === null) return null;

    return parseClaims(raw);
  }
}

function ticketKey(ticket: string): string {
  return `${TICKET_PREFIX}${ticket}`;
}

/** Validates the stored value, because Redis is a shared boundary, not a type system. */
function parseClaims(raw: string): RealtimeTicketClaims | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) return null;
  const candidate = parsed as Record<string, unknown>;

  if (typeof candidate['userId'] !== 'string') return null;
  if (typeof candidate['tenantId'] !== 'string') return null;
  if (typeof candidate['membershipId'] !== 'string') return null;
  if (typeof candidate['sessionId'] !== 'string') return null;

  const permissions = candidate['permissions'];
  if (!Array.isArray(permissions) || permissions.some((entry) => typeof entry !== 'string')) {
    return null;
  }

  return {
    userId: candidate['userId'],
    tenantId: candidate['tenantId'],
    membershipId: candidate['membershipId'],
    sessionId: candidate['sessionId'],
    permissions: permissions as PermissionKey[],
  };
}
