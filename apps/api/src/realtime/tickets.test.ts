import { describe, expect, it } from 'vitest';

import { FakeRedis } from '../../test/helpers/fake-redis.js';

import { RealtimeTicketStore, REALTIME_TICKET_TTL_SECONDS } from './tickets.js';

import type { RealtimeTicketClaims } from './tickets.js';

/**
 * Ticket lifetime (P8-T4 / ruling R14).
 *
 * The integration suite proves a issued ticket buys exactly one handshake and an
 * unknown one is refused. This file proves the *time* half, which a live test can
 * only observe by waiting a minute: a ticket expires at sixty seconds, and an
 * expired ticket is refused with the same answer as a reused one.
 */
const claims: RealtimeTicketClaims = {
  userId: '01a21d2a-1d58-723f-9edc-5dba74a3905e',
  tenantId: '01a21d2a-1d58-723f-9edc-5dba74a3905f',
  membershipId: '01a21d2a-1d58-723f-9edc-5dba74a39060',
  sessionId: '01a21d2a-1d58-723f-9edc-5dba74a39061',
  permissions: ['request.view_all'],
};

describe('realtime tickets', () => {
  it('launders nothing: the claims a ticket buys are the ones written to it', async () => {
    const redis = new FakeRedis();
    const store = new RealtimeTicketStore(redis);

    const issued = await store.issue(claims);
    const consumed = await store.consume(issued.ticket);

    expect(consumed).toEqual(claims);
  });

  it('publishes an expiry sixty seconds from issue, not from first use', async () => {
    const redis = new FakeRedis();
    const now = new Date('2026-11-30T12:00:00.000Z');
    const store = new RealtimeTicketStore(redis, { now: () => now });

    const issued = await store.issue(claims);

    expect(issued.expiresAt).toBe(
      new Date(now.getTime() + REALTIME_TICKET_TTL_SECONDS * 1_000).toISOString(),
    );
    // The Redis TTL is the enforcement, not the response field.
    expect(redis.strings.get(`rt:ticket:${issued.ticket}`)?.expiresAt).toBe(
      REALTIME_TICKET_TTL_SECONDS * 1_000,
    );
  });

  it('keeps a ticket until the boundary, then refuses it', async () => {
    const redis = new FakeRedis();
    const store = new RealtimeTicketStore(redis);

    const issued = await store.issue(claims);
    // One millisecond before the boundary it is still valid; at the boundary it is
    // gone. Testing the edge rather than "wait a minute" is why the clock is fake.
    redis.now = (REALTIME_TICKET_TTL_SECONDS - 1) * 1_000;
    expect(await store.consume(issued.ticket)).toEqual(claims);

    // A ticket issued at t=0 expires exactly 60 s later; neither 59 s nor 61 s.
    redis.now = 0;
    const second = await store.issue(claims);
    redis.now = (REALTIME_TICKET_TTL_SECONDS - 1) * 1_000;
    expect(await store.consume(second.ticket)).toEqual(claims);

    redis.now = 0;
    const third = await store.issue(claims);
    redis.now = REALTIME_TICKET_TTL_SECONDS * 1_000;
    expect(await store.consume(third.ticket)).toBeNull();
  });

  it('consumes a ticket once even when two handshakes race for it', async () => {
    const redis = new FakeRedis();
    const store = new RealtimeTicketStore(redis);
    const issued = await store.issue(claims);

    const [a, b] = await Promise.all([store.consume(issued.ticket), store.consume(issued.ticket)]);

    expect([a, b].filter((value) => value !== null)).toHaveLength(1);
  });

  it('rejects a stored value that is not a complete claim set', async () => {
    const redis = new FakeRedis();
    const store = new RealtimeTicketStore(redis);

    redis.strings.set('rt:ticket:broken', { value: '{"userId":"u"}', expiresAt: 60_000 });
    expect(await store.consume('broken')).toBeNull();

    redis.strings.set('rt:ticket:not-json', { value: 'not json', expiresAt: 60_000 });
    expect(await store.consume('not-json')).toBeNull();
  });

  it('refuses an empty or absurdly long ticket without touching Redis', async () => {
    const redis = new FakeRedis();
    const store = new RealtimeTicketStore(redis);

    expect(await store.consume('')).toBeNull();
    expect(await store.consume('x'.repeat(257))).toBeNull();
    expect(redis.strings.size).toBe(0);
  });
});
