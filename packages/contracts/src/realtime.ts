import { z } from 'zod';

/**
 * The realtime handshake contract (P8-T4).
 *
 * The socket itself is not described here — it has no request/response pairs the
 * OpenAPI document could express. What *is* part of the HTTP contract is the
 * ticket: the one-time credential a browser gets from the REST API and presents
 * in the Socket.IO handshake (ruling R14).
 *
 * The response carries the expiry as an ISO timestamp rather than a lifetime in
 * seconds, so a client can decide to refresh against its own clock without
 * assuming the two clocks agree.
 */
export const realtimeTicketResponseSchema = z.object({
  /** 32 random bytes, base64url. Opaque: it means nothing without the server's Redis. */
  ticket: z.string().min(1),
  /** When the ticket stops working. Sixty seconds after issue. */
  expiresAt: z.string().datetime(),
});

export type RealtimeTicketResponse = z.infer<typeof realtimeTicketResponseSchema>;
