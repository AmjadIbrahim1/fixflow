import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { createLogger } from './logger.js';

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
});
