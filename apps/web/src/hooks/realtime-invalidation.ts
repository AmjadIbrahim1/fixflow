import { REALTIME_EVENTS } from '@fixflow/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { useRealtimeClient, useSocket } from './use-socket';

import type { RealtimeEventName } from '@fixflow/shared';

import { useActiveOrganizationId } from '@/features/auth/use-session';

/**
 * Turns realtime hints into cache invalidation (P8-T5).
 *
 * An event carries ids and nothing else, so the client cannot patch a row from it
 * — and must not, because visibility is enforced by the REST endpoints and a
 * patched row would be the one place that is not. What the client does is decide
 * *which queries to refetch*, which is why the mapping below is data rather than
 * logic spread across components.
 *
 * The mapping is deliberately narrow. Refetching `['requests']` on every event
 * would be correct and cost one list request per neighbour's comment; naming the
 * detail, the timeline and the comments of the affected request costs three small
 * requests and refetches nothing the user is looking at. A page that is not open
 * has no observer, so `invalidateQueries` marks it stale without a request — the
 * cost of the narrow map is paid only by screens that are actually rendered.
 */

type EventPayload = Record<string, unknown>;

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * The query keys one event makes stale.
 *
 * Exported on its own because it is the whole rule, and because the test that
 * matters ("an event invalidates the right query key") should assert it directly
 * rather than infer it from refetch counts.
 */
export function queryKeysForEvent(
  event: RealtimeEventName,
  payload: EventPayload,
  organizationId: string,
): readonly (readonly unknown[])[] {
  const requestId = asString(payload['requestId']);

  switch (event) {
    case 'request.created':
      return [
        ['requests', organizationId, 'list'],
        // A new request changes the dashboard's counts, and the API caches them for
        // a minute — invalidating the key is what makes the numbers card catch up
        // without waiting for that window to lapse.
        ['dashboard', organizationId],
      ];

    case 'request.updated':
      return [
        ['requests', organizationId, 'list'],
        ['dashboard', organizationId],
        ...(requestId === null
          ? []
          : [
              ['requests', organizationId, 'detail', requestId],
              ['requests', organizationId, 'activity', requestId],
            ]),
      ];

    case 'comment.created':
      return requestId === null
        ? [['requests', organizationId]]
        : [
            ['requests', organizationId, 'comments', requestId],
            ['requests', organizationId, 'activity', requestId],
          ];

    case 'workorder.assigned':
    case 'workorder.status_changed':
      return [
        ['work-orders'],
        // Assignment and status change the unassigned count and the workload bars.
        ['dashboard', organizationId],
        // Both paths call `syncRequestStatus`, which can change the parent
        // request's status and always appends an activity event — so the queue and
        // the timeline are stale too, not just the detail card.
        ['requests', organizationId, 'list'],
        ...(requestId === null
          ? []
          : [
              ['requests', organizationId, 'detail', requestId],
              ['requests', organizationId, 'activity', requestId],
            ]),
      ];

    case 'notification.created':
      return [['notifications', organizationId]];

    case 'sla.breached':
      return [
        ['sla'],
        ['dashboard', organizationId],
        ['requests', organizationId, 'list'],
        ...(requestId === null
          ? []
          : [
              ['requests', organizationId, 'detail', requestId],
              // The scan writes a `sla_escalated` activity row; an open timeline
              // must show it without a manual refresh.
              ['requests', organizationId, 'activity', requestId],
            ]),
      ];

    case 'session.revoked':
      // The server has already disconnected this socket. Re-reading the session is
      // what turns "signed out" into the app's ordinary 401 path; without it the
      // user sits on a screen whose every request is about to fail.
      return [['auth']];
  }
}

/**
 * Everything a reconnect has to re-read (edge Q77).
 *
 * Events published while the socket was down were never queued for this client and
 * are not replayed. The only correct recovery is to treat the whole realtime-backed
 * surface as stale — which is what the app would have been doing by hand if the
 * socket had silently stopped working.
 */
export function reconnectQueryKeys(organizationId: string): readonly (readonly unknown[])[] {
  return [
    ['notifications', organizationId],
    ['requests', organizationId],
    ['work-orders'],
    ['sla'],
    ['dashboard', organizationId],
  ];
}

const EVENTS = Object.values(REALTIME_EVENTS) as RealtimeEventName[];

/**
 * Subscribes once per app shell and keeps the query cache honest.
 *
 * Mounted in `AppShell`, which only renders inside an active membership, so a
 * connection is never opened for a visitor.
 */
export function useRealtimeInvalidation(): void {
  const organizationId = useActiveOrganizationId();
  const queryClient = useQueryClient();
  const client = useRealtimeClient();
  const { generation } = useSocket();

  useEffect(() => {
    if (client === null || organizationId === undefined) return undefined;

    const unsubscribers = EVENTS.map((event) =>
      client.on(event, (payload) => {
        const body = payload as EventPayload;

        // A socket holds one tenant's session, so this is defence in depth: an
        // event that names another tenant is dropped rather than trusted.
        const tenantId = body['tenantId'];
        if (typeof tenantId === 'string' && tenantId !== organizationId) return;

        for (const queryKey of queryKeysForEvent(event, body, organizationId)) {
          void queryClient.invalidateQueries({ queryKey });
        }
      }),
    );

    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [client, organizationId, queryClient]);

  useEffect(() => {
    // `generation` is 0 for the first connect: there is nothing to catch up on.
    if (generation === 0 || organizationId === undefined) return;
    for (const queryKey of reconnectQueryKeys(organizationId)) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [generation, organizationId, queryClient]);
}
