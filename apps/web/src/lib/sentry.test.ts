import * as Sentry from '@sentry/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import {
  captureException,
  createWebSentry,
  readWebSentryEnv,
  reportRequestFailure,
  resetSentry,
  setupSentry,
} from './sentry';

import type { TelemetryTransport } from './sentry';

/**
 * Browser telemetry (P13-T5).
 *
 * The proof is taken at the transport again: what the Sentry server would store,
 * not that a function was called. The browser case has one property the server
 * cases do not — a build without a DSN must behave identically, because the
 * value is baked into the bundle and nothing can add it at runtime.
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

/** 32 hex characters, or `Sentry.init` rejects the DSN and sends nothing. */
const FAKE_DSN = 'https://0123456789abcdef0123456789abcdef@o0.ingest.sentry.io/1';

afterEach(async () => {
  resetSentry();
  vi.unstubAllEnvs();
  // Each case initialises its own client on purpose; without closing it, the
  // next `init` warns that state from two clients can mix.
  await Sentry.close(100);
});

describe('readWebSentryEnv', () => {
  it('treats an empty build variable as absent', () => {
    vi.stubEnv('VITE_SENTRY_DSN', '');
    vi.stubEnv('VITE_SENTRY_ENVIRONMENT', '');
    vi.stubEnv('VITE_RELEASE_VERSION', '');

    const env = readWebSentryEnv();

    expect(env.dsn).toBeUndefined();
    expect(env.release).toBeUndefined();
    // An empty environment falls back to the build mode rather than labelling
    // every event with an empty string.
    expect(env.environment).toBe(import.meta.env.MODE);
  });

  it('reads the three values when the build supplied them', () => {
    vi.stubEnv('VITE_SENTRY_DSN', FAKE_DSN);
    vi.stubEnv('VITE_SENTRY_ENVIRONMENT', 'preview');
    vi.stubEnv('VITE_RELEASE_VERSION', '0.3.0');

    const env = readWebSentryEnv();

    expect(env).toMatchObject({
      dsn: FAKE_DSN,
      environment: 'preview',
      release: '0.3.0',
    });
  });

  it('clamps a bad sample rate to no tracing', () => {
    vi.stubEnv('VITE_SENTRY_TRACES_SAMPLE_RATE', 'not-a-number');
    expect(readWebSentryEnv().tracesSampleRate).toBe(0);
  });
});

describe('createWebSentry', () => {
  it('is disabled without a DSN and reports nothing', async () => {
    const recorder = recordingTransport();
    const sentry = createWebSentry({ environment: 'test' }, { transport: recorder.transport });

    expect(sentry.enabled).toBe(false);
    expect(() => sentry.captureException(new Error('boom'))).not.toThrow();
    await sentry.close();

    expect(recorder.events()).toHaveLength(0);
  });

  it('tags a crash with the request id and the route, and scrubs PII', async () => {
    const recorder = recordingTransport();
    const sentry = createWebSentry(
      { dsn: FAKE_DSN, environment: 'preview', release: '0.3.0' },
      { transport: recorder.transport },
    );

    const error = new Error(
      'could not load sara@example.com from https://api.example.com/x?sig=dead',
    );
    Object.assign(error, { status: 500 });

    sentry.captureException(error, { requestId: 'req-9', route: '/app/requests' });
    await sentry.close();

    const event = recorder.events()[0];
    if (event === undefined) throw new Error('no event was recorded');

    expect(event['tags']).toMatchObject({ request_id: 'req-9', route: '/app/requests' });
    expect(event['release']).toBe('0.3.0');
    expect(event['environment']).toBe('preview');

    const serialised = JSON.stringify(event);
    expect(serialised).not.toContain('sara@example.com');
    expect(serialised).not.toContain('sig=dead');
    expect(serialised).toContain('https://api.example.com/x');
  });
});

describe('reportRequestFailure', () => {
  it('reports a 5xx with its request id', async () => {
    const recorder = recordingTransport();
    setupSentry({ dsn: FAKE_DSN, environment: 'test' }, { transport: recorder.transport });

    reportRequestFailure(new ApiError('INTERNAL_ERROR', 500, 'boom', undefined, 'req-5'), '/app');

    const event = recorder.events()[0];
    if (event === undefined) throw new Error('no event was recorded');
    expect(event['tags']).toMatchObject({ request_id: 'req-5', route: '/app' });
    expect(event['extra']).toEqual({ status: 500 });
  });

  it('ignores a 4xx, because a rejected form is not an alert', async () => {
    const recorder = recordingTransport();
    setupSentry({ dsn: FAKE_DSN, environment: 'test' }, { transport: recorder.transport });

    reportRequestFailure(new ApiError('VALIDATION_ERROR', 400, 'bad'), '/app');
    reportRequestFailure(new ApiError('FORBIDDEN', 403, 'no'), '/app');
    reportRequestFailure(new ApiError('NETWORK_ERROR', 0, 'offline'), '/app');
    reportRequestFailure(new Error('no status at all'), '/app');

    expect(recorder.events()).toHaveLength(0);
  });

  it('is a no-op before telemetry is installed', () => {
    // The query client is built in tests that never call `setupSentry`; every
    // call site has to work without it.
    expect(() => reportRequestFailure(new ApiError('INTERNAL_ERROR', 500, 'boom'))).not.toThrow();
  });
});

describe('setupSentry', () => {
  it('replaces the module-level reporter, and installing again replaces it once more', async () => {
    const recorder = recordingTransport();

    setupSentry({ dsn: FAKE_DSN, environment: 'test' }, { transport: recorder.transport });
    captureException(new Error('first'));
    // The SDK hands the event to the transport on a tick.
    await new Promise((resolve) => setTimeout(resolve, 50));

    resetSentry();
    captureException(new Error('after reset'));
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Only the first report had a reporter installed.
    expect(recorder.events()).toHaveLength(1);
  });
});
