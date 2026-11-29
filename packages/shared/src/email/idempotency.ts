/**
 * Deterministic idempotency keys for outbound email (P8-T2, edgeCases Q75).
 *
 * A retried job must not send the same mail twice. The consumer already claims a
 * job by `(tenant, queue, jobId)` inside the transaction that performs the work,
 * so the producer's only job is to derive the *same* `jobId` every time the same
 * logical message is enqueued.
 *
 * The key is `(event, recipient, entityId, version)`:
 *
 *  - `event` is the template — "assigned" and "status changed" are different
 *    messages even when they concern the same work order;
 *  - `recipient` distinguishes the two sides of an email change;
 *  - `entityId` is the row the message is about (a token, a membership, a work
 *    order). A new token is a new message, even if nothing else changed;
 *  - `version` separates two sends for the same entity — the status changed
 *    twice, so the second change is a second message.
 *
 * The recipient is hashed rather than embedded: BullMQ keys end up in Redis and
 * in logs, and an email address is personal data that does not need to be there.
 * The hash is a pure-JS 64-bit mix (cyrb53) so this module stays usable in the
 * browser bundle, where `node:crypto` is not available.
 */

export interface EmailIdempotencyInput {
  /** The template name, e.g. `work-order-assigned`. */
  event: string;
  /** The recipient address. Normalized to lower case. */
  recipient: string;
  /** The row the message is about: token id, membership id, work-order id. */
  entityId: string;
  /** Distinguishes repeat events for the same entity. */
  version: string | number;
}

export function emailIdempotencyKey(input: EmailIdempotencyInput): string {
  const event = slug(input.event);
  const entityId = slug(input.entityId);
  const version = slug(String(input.version));
  const recipient = input.recipient.trim().toLowerCase();

  if (event === '' || entityId === '' || recipient === '') {
    throw new Error('emailIdempotencyKey requires an event, a recipient and an entity id');
  }

  return `email_${event}_${entityId}_${version}_${hash64(recipient)}`;
}

/**
 * Keeps the readable parts of the key safe for BullMQ.
 *
 * BullMQ job ids may not contain `:`, and a caller-supplied entity id could
 * contain anything. Replacing every run of unsupported characters with one dash
 * keeps the key greppable without letting it change shape.
 */
function slug(value: string): string {
  return value
    .trim()
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** cyrb53 — a fast, deterministic 53-bit string hash, printed as 16 hex digits. */
function hash64(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2_654_435_761);
    h2 = Math.imul(h2 ^ code, 1_597_334_677);
  }

  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507) ^ Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507) ^ Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);

  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}
