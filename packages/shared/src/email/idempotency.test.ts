import { describe, expect, it } from 'vitest';

import { emailIdempotencyKey } from './idempotency.js';

/**
 * The idempotency key (P8-T2, edgeCases Q75).
 *
 * The worker's claim is only as good as the key the producer derives: if two
 * enqueues of the same message produce different ids, the claim cannot see the
 * duplicate, and the recipient gets the mail twice. These tests pin the four
 * inputs that must change it and the one normalization that must not.
 */
describe('emailIdempotencyKey', () => {
  const base = {
    event: 'work-order-assigned',
    recipient: 'tech@example.test',
    entityId: '0193f2a4-6f5e-7c3d-9a10-2b3c4d5e6f70',
    version: 1,
  };

  it('is stable for the same event, recipient, entity and version', () => {
    expect(emailIdempotencyKey(base)).toBe(emailIdempotencyKey({ ...base }));
  });

  it('treats addresses case-insensitively, like the database does', () => {
    expect(emailIdempotencyKey(base)).toBe(
      emailIdempotencyKey({ ...base, recipient: 'TECH@Example.TEST' }),
    );
  });

  it('changes when the recipient, entity, event or version changes', () => {
    const key = emailIdempotencyKey(base);

    expect(emailIdempotencyKey({ ...base, recipient: 'other@example.test' })).not.toBe(key);
    expect(emailIdempotencyKey({ ...base, entityId: 'another-entity' })).not.toBe(key);
    expect(emailIdempotencyKey({ ...base, event: 'sla-alert' })).not.toBe(key);
    expect(emailIdempotencyKey({ ...base, version: 2 })).not.toBe(key);
  });

  it('never contains a colon, which BullMQ reserves in a job id', () => {
    const key = emailIdempotencyKey({
      ...base,
      entityId: 'a:b c',
      event: 'status:changed',
    });

    expect(key).not.toContain(':');
    expect(key).not.toContain(' ');
    expect(key.startsWith('email_')).toBe(true);
  });

  it('refuses an empty event, recipient or entity', () => {
    expect(() => emailIdempotencyKey({ ...base, event: '  ' })).toThrow();
    expect(() => emailIdempotencyKey({ ...base, recipient: '  ' })).toThrow();
    expect(() => emailIdempotencyKey({ ...base, entityId: '  ' })).toThrow();
  });
});
