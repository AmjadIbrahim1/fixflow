import { realtimeRooms } from '@fixflow/shared';
import { describe, expect, it, vi } from 'vitest';

import { createRealtimePublisher } from './realtime.js';

/**
 * The worker's publish path (P8-T4).
 *
 * What is worth testing here is not that Socket.IO works — it is that this
 * process publishes to the *rooms the shared rule names*, on the channel the
 * API's adapter listens to, and that a dead broker cannot take the SLA scan down
 * with it. All three are properties of this module rather than of the library, and
 * the third is the one that would turn a Redis blip into a silent backlog.
 */
function fakeRedis(publish: (channel: string, message: string) => unknown = () => 1) {
  const calls: { channel: string; message: string }[] = [];
  return {
    calls,
    client: {
      publish(channel: string, message: string) {
        calls.push({ channel, message });
        return publish(channel, message);
      },
    },
  };
}

describe('worker realtime publisher', () => {
  it('publishes an SLA breach to the staff room on the adapter channel', () => {
    const redis = fakeRedis();
    const publisher = createRealtimePublisher({ redis: redis.client, log: () => undefined });

    publisher.publish({
      type: 'sla.breached',
      tenantId: 'tenant-1',
      requestId: 'request-1',
      level: 2,
      reason: 'resolution_target_passed',
    });

    expect(redis.calls).toHaveLength(1);
    const [call] = redis.calls;
    // The adapter's channel format, which is what makes cross-process delivery
    // work at all: `socket.io#<namespace>#<rooms…>#` when rooms are named.
    expect(call?.channel).toBe(`socket.io#/#${realtimeRooms.staff('tenant-1')}#`);
    // MessagePack, not JSON: encoded bytes are what the adapter decodes.
    expect(Buffer.isBuffer(call?.message)).toBe(true);
  });

  it('addresses the recipient’s inbox for a notification signal', () => {
    const redis = fakeRedis();
    const publisher = createRealtimePublisher({ redis: redis.client, log: () => undefined });

    publisher.publish({
      type: 'notification.created',
      tenantId: 'tenant-1',
      recipientMemberId: 'member-9',
      notificationId: 'notification-1',
      notificationType: 'workorder_assigned',
    });

    expect(redis.calls[0]?.channel).toBe(
      `socket.io#/#${realtimeRooms.member('tenant-1', 'member-9')}#`,
    );
  });

  it('logs and swallows a broker failure instead of failing the scan', () => {
    const redis = fakeRedis(() => {
      throw new Error('redis is down');
    });
    const log = vi.fn();
    const publisher = createRealtimePublisher({ redis: redis.client, log });

    expect(() =>
      publisher.publish({
        type: 'sla.breached',
        tenantId: 'tenant-1',
        requestId: 'request-1',
        level: 1,
        reason: 'response_target_passed',
      }),
    ).not.toThrow();

    expect(log).toHaveBeenCalledWith(
      'realtime publish failed',
      expect.objectContaining({ error: 'redis is down', type: 'sla.breached' }),
    );
  });
});
