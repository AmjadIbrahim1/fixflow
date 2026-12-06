// Side-effect import: installs `.openapi()` on Zod before the calls below run.
import '../extend-zod.js';
import { realtimeTicketResponseSchema } from '@fixflow/contracts';

import { ErrorEnvelope, registry } from '../registry-core.js';

/** OpenAPI entry for the realtime bootstrap route (P8-T4). */
const RealtimeTicketResponse = realtimeTicketResponseSchema.openapi('RealtimeTicketResponse');

/**
 * `POST /realtime/ticket` — the only HTTP surface of the socket layer.
 *
 * It is documented as one operation with one response because that is all it is:
 * the tenant comes from the session's active membership, there is no body, and a
 * caller without a live membership never reaches the handler. The socket protocol
 * itself is deliberately not in this document — OpenAPI describes HTTP, and a
 * WebSocket handshake that begins with a ticket is better explained by the note
 * in `docs/realtime.md` than by a schema that would misrepresent it.
 */
export function registerRealtimePaths(): void {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: ErrorEnvelope } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/realtime/ticket',
    tags: ['Realtime'],
    summary: 'Issue a one-time realtime ticket',
    description: [
      'Returns a single-use, sixty-second ticket for the Socket.IO handshake (ruling R14).',
      'The socket presents it in `handshake.auth.ticket`; the server consumes it with `GETDEL`,',
      'so a ticket that is replayed — or leaked from a proxy log — buys nothing. The claims',
      '(user, tenant, membership, permissions) are written server-side from the session’s',
      'resolved tenant context, never from anything the caller sends.',
    ].join(' '),
    security: [{ sessionCookie: [] }],
    responses: {
      201: {
        description: 'The ticket and the moment it stops being valid.',
        content: { 'application/json': { schema: RealtimeTicketResponse } },
      },
      401: errorResponse('`SESSION_EXPIRED`: sign in again.'),
      403: errorResponse(
        '`MEMBERSHIP_PENDING` or `MEMBERSHIP_REJECTED`: the caller is not an active member.',
      ),
      404: errorResponse('No active membership in any organization.'),
    },
  });
}
