import { describe, expect, it, vi } from 'vitest';

import { createSuppressedMailDriver } from './suppressed.js';

/**
 * The no-op transport (P13-T6 / edge Q100, renamed 2026-12-06).
 *
 * It used to be "the demo transport"; it is now the `MAIL_DRIVER=none` transport,
 * because whether a demo sends mail is an operator's decision about a sending
 * domain, not a property of being a demo.
 *
 * The requirement is negative — "nothing leaves the process" — so the test is a
 * spy that must not be called, not a spy that must be. What the driver has to do
 * instead is *succeed*, because a rejected send would retry and then dead-letter a
 * job nobody can action.
 */
const message = {
  to: 'sara@example.com',
  subject: 'تعيين طلب صيانة',
  text: 'body',
  html: '<p>body</p>',
};

describe('createSuppressedMailDriver', () => {
  it('accepts a message without touching any transport', async () => {
    const log = vi.fn();
    const driver = createSuppressedMailDriver(log);

    await expect(driver.send(message)).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledTimes(1);
    const [line, meta] = log.mock.calls[0] ?? [];
    expect(line).toContain('disabled');
    // The recipient is logged so an operator can prove suppression is on; the
    // message body never is.
    expect(meta).toEqual({ to: 'sara@example.com' });
  });

  it('works without a logger, because a quiet deployment may run with silent logging', async () => {
    const driver = createSuppressedMailDriver();

    await expect(driver.send(message)).resolves.toBeUndefined();
  });
});
