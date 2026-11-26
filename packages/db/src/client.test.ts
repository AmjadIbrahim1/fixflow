import { describe, expect, it } from 'vitest';

import { createPool } from './client.js';

/**
 * Pool behaviour that unit tests can prove without a server.
 *
 * The crash-on-idle-error case is the important one: it is invisible in a happy
 * path and only appears when a database restarts under load, which is exactly
 * when a crash loop does the most damage.
 */
describe('createPool', () => {
  // A connection string that is never dialled: these tests only inspect the
  // pool object, they never connect.
  const connectionString = 'postgresql://user:pass@127.0.0.1:1/none';

  it('attaches an error listener so an idle client failure cannot become fatal', () => {
    // `pg` re-emits client errors on the pool. An EventEmitter `error` with no
    // listener throws, which in Node means an uncaught exception and a dead
    // process. Assert the listener exists rather than relying on trying to crash
    // it, so the guarantee is checked at the construction site.
    const pool = createPool({ connectionString });

    expect(pool.listenerCount('error')).toBeGreaterThan(0);

    void pool.end();
  });

  it('forwards an idle error to the supplied handler', () => {
    const seen: Error[] = [];
    const pool = createPool({ connectionString, onIdleError: (error) => seen.push(error) });

    const failure = new Error('terminating connection due to administrator command');
    pool.emit('error', failure);

    expect(seen).toEqual([failure]);

    void pool.end();
  });

  it('tolerates an idle error when no handler is supplied', () => {
    const pool = createPool({ connectionString });

    // Must not throw. This is the exact scenario that killed the process before
    // the listener was added.
    expect(() => pool.emit('error', new Error('connection reset'))).not.toThrow();

    void pool.end();
  });

  it('applies the documented defaults', () => {
    const pool = createPool({ connectionString });

    expect(pool.options.max).toBe(10);
    expect(pool.options.idleTimeoutMillis).toBe(30_000);
    expect(pool.options.connectionTimeoutMillis).toBe(10_000);

    void pool.end();
  });
});
