import { describe, expect, it } from 'vitest';

import { scrubCredentials, scrubSentryEvent, scrubText } from './observability.js';

/**
 * The scrubber is the only thing standing between a production error and a
 * third-party system that stores it forever. These tests assert the shapes this
 * product actually emits: a database URL in a driver error, a signed attachment
 * URL in a breadcrumb, a recipient address in a queued-mail payload, and a
 * password in a login body.
 */
describe('scrubCredentials', () => {
  it('leaves ordinary text untouched', () => {
    expect(scrubCredentials('Route GET /requests/42 does not exist')).toBe(
      'Route GET /requests/42 does not exist',
    );
  });

  it('removes the password from a connection URL', () => {
    expect(scrubCredentials('connect redis://:redis-pw@cache:6379/0 failed')).not.toContain(
      'redis-pw',
    );
  });

  it('removes a bearer token', () => {
    expect(scrubCredentials('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def.ghi');
  });

  it('removes a password given as a pair', () => {
    expect(scrubCredentials('login failed password=hunter2')).not.toContain('hunter2');
  });
});

describe('scrubText', () => {
  it('redacts an e-mail address', () => {
    expect(scrubText('could not reach sara.hassan@example.com')).toBe('could not reach [email]');
  });

  it('drops a signed URL query but keeps the path', () => {
    const scrubbed = scrubText(
      'fetching https://api.example.com/api/v1/files/abc.pdf?expires=1&sig=deadbeef now',
    );

    expect(scrubbed).toContain('https://api.example.com/api/v1/files/abc.pdf');
    expect(scrubbed).not.toContain('sig=deadbeef');
    expect(scrubbed).not.toContain('expires=1');
  });

  it('drops the fragment as well', () => {
    expect(scrubText('see https://example.com/report#token=abc')).not.toContain('token=abc');
  });

  it('still removes credentials from a URL authority', () => {
    expect(scrubText('postgres://fixflow:hunter2@db:5432/fixflow')).not.toContain('hunter2');
  });
});

describe('scrubSentryEvent', () => {
  it('drops the user object entirely', () => {
    const scrubbed = scrubSentryEvent({
      user: { id: 'u1', email: 'sara@example.com', ip_address: '10.0.0.1' },
      message: 'boom',
    });

    expect(scrubbed).not.toHaveProperty('user');
  });

  it('drops the request body, cookies, headers, and query string', () => {
    const scrubbed = scrubSentryEvent({
      request: {
        url: 'https://api.example.com/api/v1/auth/login?next=%2Fapp#top',
        method: 'POST',
        headers: { cookie: 'ff_session=abc', authorization: 'Bearer x' },
        cookies: { ff_session: 'abc' },
        data: { email: 'sara@example.com', password: 'hunter2' },
        query_string: 'next=%2Fapp',
      },
    });

    expect(scrubbed.request).toEqual({
      url: 'https://api.example.com/api/v1/auth/login',
      method: 'POST',
    });
  });

  it('scrubs the exception message and keeps the stack', () => {
    const scrubbed = scrubSentryEvent({
      exception: {
        values: [
          {
            type: 'Error',
            value: 'no member for sara@example.com via postgres://u:hunter2@db/fixflow',
            stacktrace: { frames: [{ filename: 'service.js', function: 'find' }] },
          },
        ],
      },
    });

    const value = scrubbed.exception as { values: Array<{ value: string; stacktrace?: unknown }> };
    expect(value.values[0]?.value).not.toContain('sara@example.com');
    expect(value.values[0]?.value).not.toContain('hunter2');
    expect(value.values[0]?.stacktrace).toEqual({
      frames: [{ filename: 'service.js', function: 'find' }],
    });
  });

  it('scrubs breadcrumb URLs and console arguments', () => {
    const scrubbed = scrubSentryEvent({
      breadcrumbs: [
        {
          category: 'fetch',
          message: 'GET https://cdn.example.com/a.png?X-Amz-Signature=deadbeef',
          data: {
            url: 'https://cdn.example.com/a.png?X-Amz-Signature=deadbeef',
            to: 'sara@example.com',
          },
        },
      ],
    });

    const serialised = JSON.stringify(scrubbed.breadcrumbs);
    expect(serialised).not.toContain('deadbeef');
    expect(serialised).not.toContain('sara@example.com');
    expect(serialised).toContain('https://cdn.example.com/a.png');
  });

  it('filters a queued-mail payload appended as an extra', () => {
    const scrubbed = scrubSentryEvent({
      extra: {
        payload: {
          to: 'sara@example.com',
          template: 'password-reset',
          data: { token: 'reset-token-abc', actionUrl: 'https://web/reset?token=abc' },
        },
      },
    });

    const serialised = JSON.stringify(scrubbed.extra);
    expect(serialised).not.toContain('sara@example.com');
    expect(serialised).not.toContain('reset-token-abc');
    expect(serialised).toContain('password-reset');
  });

  it('keeps a request id tag, which is what links the event to the log line', () => {
    const scrubbed = scrubSentryEvent({
      tags: { request_id: 'a3f1c2d4-0000-4000-8000-000000000000', queue: 'email' },
    });

    expect(scrubbed.tags).toEqual({
      request_id: 'a3f1c2d4-0000-4000-8000-000000000000',
      queue: 'email',
    });
  });

  it('drops a tag that names a person', () => {
    const scrubbed = scrubSentryEvent({ tags: { email: 'sara@example.com', path: '/requests' } });

    expect(scrubbed.tags).toEqual({ path: '/requests' });
  });

  it('truncates an over-deep payload instead of forwarding it', () => {
    let nested: Record<string, unknown> = { secretValue: 'hunter2' };
    for (let index = 0; index < 10; index += 1) nested = { level: nested };

    const serialised = JSON.stringify(scrubSentryEvent({ extra: { nested } }));

    expect(serialised).toContain('[Truncated]');
    expect(serialised).not.toContain('hunter2');
  });

  it('caps a long array', () => {
    const values = Array.from({ length: 250 }, (_, index) => `row-${index}`);

    const scrubbed = scrubSentryEvent({ extra: { values } });

    const kept = (scrubbed.extra as { values: string[] }).values;
    expect(kept).toHaveLength(100);
  });

  it('passes envelope metadata through untouched', () => {
    const scrubbed = scrubSentryEvent({
      event_id: 'abc123',
      timestamp: 1_700_000_000,
      platform: 'node',
      level: 'error',
    } as { message?: string } & Record<string, unknown>);

    expect(scrubbed).toMatchObject({ event_id: 'abc123', platform: 'node', level: 'error' });
  });

  it('leaves a non-object message safe', () => {
    const scrubbed = scrubSentryEvent({ message: { formatted: 'sara@example.com' } });

    expect(JSON.stringify(scrubbed.message)).not.toContain('sara@example.com');
  });
});
