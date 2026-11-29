import { describe, expect, it } from 'vitest';

import { createMailDriver } from './index.js';

/**
 * Transport selection (P8-T2).
 *
 * The driver is chosen once at startup, so a misconfiguration must be a startup
 * failure. A worker that accepted every job and failed every one of them five
 * times would look healthy in the queue and send nothing at all.
 */
describe('createMailDriver', () => {
  it('refuses to start with resend and no key', () => {
    expect(() =>
      createMailDriver({
        driver: 'resend',
        from: 'FixFlow <no-reply@fixflow.test>',
        smtp: { host: '127.0.0.1', port: 1025 },
      }),
    ).toThrow(/RESEND_API_KEY/);
  });

  it('builds an SMTP driver that can be closed', async () => {
    const driver = createMailDriver({
      driver: 'smtp',
      from: 'FixFlow <no-reply@fixflow.test>',
      smtp: { host: '127.0.0.1', port: 1025 },
    });

    // Constructing the transport must not connect; nothing is sent here.
    expect(typeof driver.send).toBe('function');
    await expect(Promise.resolve(driver.close?.())).resolves.toBeUndefined();
  });

  it('builds a resend driver when a key is configured', async () => {
    const driver = createMailDriver({
      driver: 'resend',
      from: 'FixFlow <no-reply@fixflow.test>',
      smtp: { host: '127.0.0.1', port: 1025 },
      resendApiKey: 're_test_key',
    });

    expect(typeof driver.send).toBe('function');
    // The HTTP driver holds no pool; `close` is deliberately absent.
    expect(driver.close).toBeUndefined();
  });
});
