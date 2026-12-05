import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createErrorReporter } from './reporter.js';

import type { TelemetryTransport } from './reporter.js';

/**
 * Same seam as the API's test (P13-T5): the transport records the envelope the
 * SDK would post, so the assertions are about the event Sentry would store —
 * after normalisation and after the scrubber.
 */

type Envelope = [Record<string, unknown>, Array<[Record<string, unknown>, unknown]>];

function recordingTransport() {
  const envelopes: Envelope[] = [];

  return {
    transport: (): TelemetryTransport => ({
      send(envelope: unknown) {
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
  };
}

/** 32 hex characters, or `Sentry.init` refuses the DSN and sends nothing. */
const FAKE_DSN = 'https://0123456789abcdef0123456789abcdef@o0.ingest.sentry.io/1';

describe('createErrorReporter', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('is a no-op without a DSN, which is the local and test default', async () => {
    const reporter = createErrorReporter({ environment: 'test' });

    expect(() => reporter.report(new Error('boom'), { queue: 'email' })).not.toThrow();
    await expect(reporter.close()).resolves.toBeUndefined();
  });

  it('treats an empty DSN as absent, which is how `.env` spells "unset"', async () => {
    const reporter = createErrorReporter({ dsn: '  ', environment: 'test' });

    expect(() => reporter.report(new Error('boom'), {})).not.toThrow();
    await expect(reporter.close()).resolves.toBeUndefined();
  });

  it('tags a job failure with the queue, job, and release', async () => {
    const recorder = recordingTransport();
    const reporter = createErrorReporter({
      dsn: FAKE_DSN,
      environment: 'staging',
      release: '0.3.0',
      transport: recorder.transport,
    });

    reporter.report(new Error('handler failed'), {
      queue: 'email',
      jobId: 'email-42',
      jobName: 'send',
      tenantId: 'tenant-1',
    });
    await reporter.close();

    const event = recorder.events()[0];
    if (event === undefined) throw new Error('no event was recorded');

    expect(event['tags']).toMatchObject({
      queue: 'email',
      jobId: 'email-42',
      jobName: 'send',
      tenantId: 'tenant-1',
    });
    expect(event['release']).toBe('0.3.0');
    expect(event['environment']).toBe('staging');
  });

  it('keeps a non-tag context as an extra so the payload is readable', async () => {
    const recorder = recordingTransport();
    const reporter = createErrorReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      transport: recorder.transport,
    });

    reporter.report(new Error('bounce'), { queue: 'email', recipient: 'someone@example.org' });
    await reporter.close();

    const event = recorder.events()[0];
    if (event === undefined) throw new Error('no event was recorded');

    // The payload is an extra — but not a verbatim one: the address is gone.
    expect(JSON.stringify(event['extra'])).not.toContain('someone@example.org');
  });

  it('strips a signed link and a token from the message', async () => {
    const recorder = recordingTransport();
    const reporter = createErrorReporter({
      dsn: FAKE_DSN,
      environment: 'test',
      transport: recorder.transport,
    });

    reporter.report(
      new Error('fetch failed https://cdn.example.com/a.pdf?sig=deadbeef token=abc123'),
      { queue: 'exports' },
    );
    await reporter.close();

    const serialised = JSON.stringify(recorder.events());
    expect(serialised).not.toContain('deadbeef');
    expect(serialised).not.toContain('abc123');
    expect(serialised).toContain('https://cdn.example.com/a.pdf');
  });

  it('never throws when the SDK rejects the configuration', async () => {
    const reporter = createErrorReporter({ dsn: 'not-a-dsn', environment: 'test' });

    // A misconfigured DSN must not kill the worker. The SDK logs the rejected
    // DSN itself and disables the client; what this module guarantees is that the
    // call site does not have to know that.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => reporter.report(new Error('boom'), {})).not.toThrow();
    consoleError.mockRestore();

    await expect(reporter.close()).resolves.toBeUndefined();
  });
});
