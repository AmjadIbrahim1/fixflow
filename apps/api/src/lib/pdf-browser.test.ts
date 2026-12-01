import { describe, expect, it } from 'vitest';

import { createLimiter, PdfBrowser, resolveBrowserExecutable } from './pdf-browser.js';

/**
 * The PDF driver's decisions that do not need a browser (P9-T4).
 *
 * Launching Chromium to prove "we found the right executable" would test Chrome,
 * not the search; and the concurrency cap is arithmetic, not rendering. Both are
 * pure here so the suite answers them in milliseconds on a machine with no browser
 * at all — the browser-bound half lives in `export-pdf.integration.test.ts`.
 */
describe('resolveBrowserExecutable', () => {
  it('prefers the configured path', () => {
    const resolved = resolveBrowserExecutable({
      configured: '/opt/chrome/chrome',
      exists: (path) => path === '/opt/chrome/chrome',
      platform: 'linux',
    });

    expect(resolved).toBe('/opt/chrome/chrome');
  });

  it('falls back to the platform list when the configured path is missing', () => {
    // A stale `PDF_BROWSER_PATH` in a deployment must not take PDFs down while a
    // perfectly good Chrome sits in the standard location.
    const resolved = resolveBrowserExecutable({
      configured: '/no/such/chrome',
      exists: (path) => path === '/usr/bin/chromium',
      platform: 'linux',
    });

    expect(resolved).toBe('/usr/bin/chromium');
  });

  it('looks where each platform installs a Chromium-based browser', () => {
    const seen: string[] = [];
    resolveBrowserExecutable({
      exists: (path) => {
        seen.push(path);
        return false;
      },
      platform: 'win32',
    });

    expect(seen).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    expect(seen).toContain('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  });

  it('answers null when the machine has no browser', () => {
    const resolved = resolveBrowserExecutable({ exists: () => false, platform: 'linux' });

    expect(resolved).toBeNull();
  });
});

describe('createLimiter', () => {
  it('never runs more than the cap at once', async () => {
    const limiter = createLimiter(2);
    let inFlight = 0;
    let peak = 0;

    const task = () => async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return 'done';
    };

    const results = await Promise.all([1, 2, 3, 4, 5, 6].map(() => limiter.run(task())));

    expect(results).toEqual(['done', 'done', 'done', 'done', 'done', 'done']);
    expect(peak).toBe(2);
  });

  it('starts queued work in the order it arrived', async () => {
    const limiter = createLimiter(1);
    const order: number[] = [];

    const run = (id: number) =>
      limiter.run(async () => {
        order.push(id);
        await Promise.resolve();
      });

    await Promise.all([run(1), run(2), run(3)]);

    expect(order).toEqual([1, 2, 3]);
  });

  it('releases the slot when a task fails, so the next one still runs', async () => {
    const limiter = createLimiter(1);

    await expect(
      limiter.run(async () => {
        throw new Error('render failed');
      }),
    ).rejects.toThrow('render failed');

    await expect(limiter.run(async () => 'after')).resolves.toBe('after');
  });
});

describe('PdfBrowser without a browser', () => {
  it('answers 503 PDF_UNAVAILABLE instead of throwing from the spawn', async () => {
    // The installation nobody made: a container built without Chromium. The
    // difference between this and a crash is that the caller can be told what
    // happened, and the operator gets a log line naming the cause.
    const errors: string[] = [];
    const browser = new PdfBrowser({
      resolveExecutable: () => null,
      onError: (_error, context) => errors.push(context),
    });

    await expect(browser.render('<html></html>')).rejects.toMatchObject({
      code: 'PDF_UNAVAILABLE',
      status: 503,
    });

    expect(errors).toContain('pdf.resolve');
    // Nothing was launched, so closing is a no-op rather than a crash at shutdown.
    await expect(browser.close()).resolves.toBeUndefined();
  });
});
