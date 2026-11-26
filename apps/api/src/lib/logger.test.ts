import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { createLogger, scrubCredentials } from './logger.js';

/** Collects log lines so assertions can inspect the emitted JSON. */
function captureStream(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  let buffer = '';
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      buffer += chunk.toString();
      callback();
    },
  });

  return {
    stream,
    lines: () =>
      buffer
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('createLogger', () => {
  it('emits JSON lines with the configured level', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ level: 'info', destination: stream });

    logger.info({ requestId: 'abc' }, 'hello');

    const [entry] = lines();
    expect(entry).toMatchObject({ level: 30, msg: 'hello', requestId: 'abc' });
  });

  it('redacts cookies, authorization headers, and secret-bearing fields', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ level: 'info', destination: stream });

    logger.info(
      {
        req: { headers: { cookie: 'ff_session=super-secret', authorization: 'Bearer token-here' } },
        password: 'hunter2',
        token: 'abc123',
        secret: 'shhh',
      },
      'sensitive',
    );

    const raw = JSON.stringify(lines());
    expect(raw).not.toContain('super-secret');
    expect(raw).not.toContain('token-here');
    expect(raw).not.toContain('hunter2');
    expect(raw).not.toContain('abc123');
    expect(raw).not.toContain('shhh');
    expect(raw).toContain('[Redacted]');
  });

  it('redacts nested refresh and access tokens', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ level: 'info', destination: stream });

    logger.info({ body: { refreshToken: 'rt-value', accessToken: 'at-value' } }, 'tokens');

    const raw = JSON.stringify(lines());
    expect(raw).not.toContain('rt-value');
    expect(raw).not.toContain('at-value');
  });

  it('suppresses entries below the configured level', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ level: 'warn', destination: stream });

    logger.info('ignored');
    logger.warn('kept');

    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ msg: 'kept' });
  });

  it('scrubs credentials embedded in an error message and stack', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ level: 'info', destination: stream });

    const error = new Error('connect failed: postgres://fixflow_app:s3cret-pw@db:5432/fixflow');
    logger.error({ err: error }, 'db down');

    const raw = JSON.stringify(lines());
    expect(raw).not.toContain('s3cret-pw');
    expect(raw).toContain('[Redacted]');
    // The useful part survives: which host, which database.
    expect(raw).toContain('db:5432/fixflow');
    expect(raw).toContain('db down');
  });

  it('scrubs bearer tokens and key=value credentials in free text', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ level: 'info', destination: stream });

    logger.error(
      { err: new Error('call failed with Bearer abc123def456 and password=hunter2') },
      'upstream',
    );

    const raw = JSON.stringify(lines());
    expect(raw).not.toContain('abc123def456');
    expect(raw).not.toContain('hunter2');
  });

  it('writes nothing at all when silent', () => {
    const { stream, lines } = captureStream();
    const logger = createLogger({ destination: stream, silent: true });

    logger.error({ err: new Error('boom') }, 'should not appear');

    expect(lines()).toHaveLength(0);
  });
});

describe('scrubCredentials', () => {
  it('leaves ordinary text untouched', () => {
    const text = 'Route GET /requests/42 does not exist';

    expect(scrubCredentials(text)).toBe(text);
  });

  it('handles a stack trace containing a connection string', () => {
    const text = 'Error: bad\n    at connect (redis://:redis-pw@cache:6379/0)';

    expect(scrubCredentials(text)).not.toContain('redis-pw');
  });
});
