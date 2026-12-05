import { describe, expect, it } from 'vitest';

import { createApiSentryReporter, type TelemetryTransport } from './sentry.js';

/**
 * Verification for the plan's sentence: "a thrown test error appears in Sentry
 * with the request id and no PII".
 *
 * There is no Sentry account here, so the proof is taken at the seam the SDK
 * would use to post the event: a transport that records the envelope instead of
 * sending it. That is stronger than mocking `Sentry.captureException`, because
 * what is asserted is the event the Sentry server would actually receive — after
 * the SDK normalised it and after `beforeSend` scrubbed it.
 */

type Envelope = [Record<string, unknown>, Array<[Record<string, unknown>, unknown]>];

interface RecordingTransport {
  transport: () => TelemetryTransport;
  /** The event payloads the SDK handed to the transport. */
  events: () => Array<Record<string, unknown>>;
  envelopeCount: () => number;
}

function recordingTransport(): RecordingTransport {
  const envelopes: Envelope[] = [];

  return {
    transport: () => ({
      send(envelope) {
        envelopes.push(envelope as Envelope);
        return Promise.resolve({ statusCode: 200 });
      },
      flush: () => Promise.resolve(true),
    }),
    events() {
      return envelopes.flatMap(([, items]) =>
        items
          .filter(([header]) => header['type'] === 'event')
          .map(([, payload]) => payload as Record<string, unknown>),
      );
    },
    envelopeCount: () => envelopes.length,
  };
}

/**
 * A DSN the SDK parses but never reaches the network: the transport is replaced.
 *
 * The public key must be 32 hexadecimal characters or `Sentry.init` rejects the
 * DSN outright — a shape mistake that silently turns the reporter into a no-op,
 * which is why the first run of this file recorded no events at all.
 */
const FAKE_DSN = 'https://0123456789abcdef0123456789abcdef@o0.ingest.sentry.io/1';

describe('createApiSentryReporter', () => {
  it('is disabled, and silent, when no DSN is configured', async () => {
    const reporter = createApiSentryReporter({ environment: 'test' });

    expect(reporter.enabled).toBe(false);
    // A missing DSN is a supported production state, so the call must not throw
    // and must not open a transport.
    expect(() => reporter.captureException(new Error('boom'))).not.toThrow();
    await expect(reporter.close()).resolves.toBeUndefined();
  });

  it('is disabled for an empty DSN, which is how `.env` spells "unset"', () => {
    const reporter = createApiSentryReporter({ dsn: '   ', environment: 'test' });

    expect(reporter.enabled).toBe(false);
  });

  it('sends an event with the request id as a tag', async () => {
    const recorder = recordingTransport();
    const reporter = createApiSentryReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      release: '0.2.0',
      transport: recorder.transport,
    });

    reporter.captureException(new Error('cannot read properties of undefined'), {
      requestId: 'a3f1c2d4-0000-4000-8000-000000000000',
      method: 'GET',
      route: '/api/v1/requests/abc',
      status: 500,
    });
    await reporter.close();

    const events = recorder.events();
    expect(events).toHaveLength(1);

    const event = events[0];
    if (event === undefined) throw new Error('no event was recorded');

    const tags = event['tags'] as Record<string, string>;
    expect(tags['request_id']).toBe('a3f1c2d4-0000-4000-8000-000000000000');
    expect(tags['http_method']).toBe('GET');
    expect(tags['route']).toBe('/api/v1/requests/abc');
    expect(event['release']).toBe('0.2.0');
    expect(event['environment']).toBe('test');
  });

  it('strips PII from the message before the event leaves the process', async () => {
    const recorder = recordingTransport();
    const reporter = createApiSentryReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      transport: recorder.transport,
    });

    reporter.captureException(
      new Error(
        'no member for sara.hassan@example.com; password=hunter2; url https://cdn.example.com/a.png?sig=deadbeef',
      ),
      { requestId: 'req-1' },
    );
    await reporter.close();

    const serialised = JSON.stringify(recorder.events());

    expect(serialised).not.toContain('sara.hassan@example.com');
    expect(serialised).not.toContain('hunter2');
    expect(serialised).not.toContain('deadbeef');
    // The path survives: an event that says nothing about where it happened is
    // not worth the storage.
    expect(serialised).toContain('https://cdn.example.com/a.png');
    // And the correlation id does survive, which is the whole point of the tag.
    expect(serialised).toContain('req-1');
  });

  it('sends no user, headers, cookies, or request body', async () => {
    const recorder = recordingTransport();
    const reporter = createApiSentryReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      transport: recorder.transport,
    });

    // A scoped user set by a future integration must still be dropped by the
    // scrubber, so the test sets it the way that integration would.
    const error = new Error('login failed');
    Object.assign(error, {
      user: { id: 'u1', email: 'sara@example.com' },
      request: { data: { password: 'hunter2' }, cookies: { ff_session: 'abc' } },
    });

    reporter.captureException(error, { requestId: 'req-2' });
    await reporter.close();

    const serialised = JSON.stringify(recorder.events());
    expect(serialised).not.toContain('hunter2');
    expect(serialised).not.toContain('ff_session');
    expect(serialised).not.toContain('sara@example.com');
  });

  it('records a thrown non-Error value instead of losing it', async () => {
    const recorder = recordingTransport();
    const reporter = createApiSentryReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      transport: recorder.transport,
    });

    reporter.captureException('not an error object', { status: 500 });
    await reporter.close();

    expect(recorder.envelopeCount()).toBeGreaterThan(0);
  });

  it('closes quietly when nothing was ever reported', async () => {
    const recorder = recordingTransport();
    const reporter = createApiSentryReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      transport: recorder.transport,
    });

    // No report, so `init` never ran and there is no transport to flush.
    await expect(reporter.close()).resolves.toBeUndefined();
    expect(recorder.envelopeCount()).toBe(0);
  });
});
