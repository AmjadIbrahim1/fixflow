import { existsSync } from 'node:fs';

import { AppError } from '@fixflow/shared';

import type { Browser, PuppeteerNode } from 'puppeteer-core';

/**
 * HTML → PDF through a headless Chromium (P9-T4).
 *
 * The report is Arabic-first, right-to-left, and shaped — three things no
 * hand-rolled PDF library does well and every browser does natively. Chromium is
 * therefore the renderer, and this module is the only place that knows it.
 *
 * ## Why the browser is lazy and shared
 *
 * Launching Chromium costs a browser process and ~100 MB. Doing that per request
 * would turn a report into a denial-of-service tool: ten concurrent exports is ten
 * browsers. Doing it at boot would pay for it on a server that never renders a
 * report, and would make every test that builds the app launch one. So the process
 * is started on the first render, reused for the rest of the process's life, and
 * the number of pages open at once is capped by a queue (`createLimiter`).
 *
 * ## Failure is a service answer, not a crash
 *
 * A deployment that forgot to install Chromium — or a browser that died — answers
 * `503 PDF_UNAVAILABLE`, which the UI can explain. The alternative, an uncaught
 * `spawn ENOENT` from inside a download handler, tells the user nothing and logs
 * a stack trace for a configuration fact.
 */

/** The page geometry a report needs; the layout decides the rest. */
export interface PdfPageOptions {
  format?: 'A4' | 'Letter';
  landscape?: boolean;
  /** Chromium's per-page footer template, with its `pageNumber`/`totalPages` slots. */
  footerTemplate?: string;
  margins?: { top: string; bottom: string; left: string; right: string };
}

/** The seam the export service depends on, so tests can render without a browser. */
export interface PdfRenderer {
  render(html: string, options?: PdfPageOptions): Promise<Uint8Array>;
  /** Releases the browser. Safe to call when nothing was ever launched. */
  close(): Promise<void>;
}

export interface PdfBrowserOptions {
  /** `PDF_BROWSER_PATH`. When it does not exist, the platform search is used. */
  executablePath?: string | undefined;
  /**
   * How the binary is found.
   *
   * Injected so the "this deployment has no browser" path can be tested: on a
   * machine with Chrome installed the search always succeeds, and the `503` a
   * browser-less container answers would otherwise never run in a suite.
   */
  resolveExecutable?: () => string | null;
  /** Pages allowed open at once. Two is enough for a report; four is a spike. */
  maxConcurrent?: number;
  /** A single render, from page open to bytes. */
  renderTimeoutMs?: number;
  /** The first launch: a warm container is fast, a cold one is not. */
  launchTimeoutMs?: number;
  /** Called with the underlying error so a log names why the browser failed. */
  onError?: (error: unknown, context: string) => void;
}

const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_RENDER_TIMEOUT_MS = 20_000;
const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;

/**
 * Where each platform usually keeps a Chromium-based browser.
 *
 * Chrome first, then Edge: both are Chromium, both print Arabic the same way, and
 * a Windows machine without Chrome has Edge preinstalled. Linux names are the
 * distribution packages, in the order they are usually installed.
 */
const PLATFORM_CANDIDATES: Record<string, string[]> = {
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/lib/chromium/chromium',
  ],
};

export interface ResolveBrowserOptions {
  configured?: string | undefined;
  /** Injected so the search can be tested without the machine's browsers. */
  exists?: (path: string) => boolean;
  platform?: NodeJS.Platform;
}

/**
 * The executable to launch, or `null` when this machine has none.
 *
 * The configured path is tried first and **then the platform list**: a stale
 * `PDF_BROWSER_PATH` in a deployment should not disable reports while a perfectly
 * good browser sits in `/usr/bin`.
 */
export function resolveBrowserExecutable(options: ResolveBrowserOptions = {}): string | null {
  const exists = options.exists ?? existsSync;
  const platform = options.platform ?? process.platform;

  if (options.configured !== undefined && options.configured !== '') {
    if (exists(options.configured)) return options.configured;
  }

  for (const candidate of PLATFORM_CANDIDATES[platform] ?? []) {
    if (exists(candidate)) return candidate;
  }

  return null;
}

/** A bounded gate: at most `maxConcurrent` tasks run, the rest wait in order. */
export interface Limiter {
  run<T>(task: () => Promise<T>): Promise<T>;
}

/**
 * A counting semaphore with a FIFO queue.
 *
 * FIFO rather than "whichever is ready": a report that waited behind five others
 * should not be overtaken by the sixth, and the queue is also what makes the
 * timeout meaningful — a caller knows how long it has been waiting.
 */
export function createLimiter(maxConcurrent: number): Limiter {
  if (maxConcurrent < 1) throw new Error('maxConcurrent must be at least 1');

  let active = 0;
  const waiting: (() => void)[] = [];

  const acquire = async (): Promise<void> => {
    if (active < maxConcurrent) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
    // The releasing task handed its slot over directly, so `active` is unchanged.
  };

  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) {
      active -= 1;
      return;
    }
    next();
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

export class PdfBrowser implements PdfRenderer {
  private readonly options: PdfBrowserOptions;
  private readonly limiter: Limiter;
  /** Resolved once and shared; `null` after a failure so the next render retries. */
  private browserPromise: Promise<Browser> | null = null;

  constructor(options: PdfBrowserOptions = {}) {
    this.options = options;
    this.limiter = createLimiter(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  }

  /**
   * Renders one document.
   *
   * The timeout covers the whole page lifetime, not just `page.pdf`: a page that
   * hangs on `setContent` would otherwise hold a slot until the browser is killed.
   */
  async render(html: string, options: PdfPageOptions = {}): Promise<Uint8Array> {
    const timeoutMs = this.options.renderTimeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;

    return this.limiter.run(async () => {
      const browser = await this.browser();

      return withTimeout(
        timeoutMs,
        async () => {
          const page = await browser.newPage();
          try {
            /**
             * No JavaScript, and no network: the document is generated from escaped
             * text and references nothing. Turning scripting off means a bug in the
             * escaping cannot execute, and the render cannot be slowed by a URL that
             * someone managed to get into the HTML.
             */
            await page.setJavaScriptEnabled(false);
            await page.setContent(html, { waitUntil: 'load' });

            const pdf = await page.pdf({
              format: options.format ?? 'A4',
              landscape: options.landscape ?? false,
              printBackground: true,
              ...(options.footerTemplate === undefined
                ? {}
                : {
                    displayHeaderFooter: true,
                    /**
                     * A blank header, not an omitted one.
                     *
                     * `displayHeaderFooter` is a single switch: turn it on for the
                     * page numbers and Chromium also stamps its own default header —
                     * the document title and a timestamp in the *browser's* locale.
                     * That is a second, uncontrolled header above the report's own,
                     * so the slot is filled with an empty div to suppress it.
                     */
                    headerTemplate: '<div></div>',
                    footerTemplate: options.footerTemplate,
                  }),
              margin: options.margins ?? {
                top: '14mm',
                bottom: '18mm',
                left: '10mm',
                right: '10mm',
              },
            });

            return new Uint8Array(pdf);
          } finally {
            // A page left open keeps its renderer process alive, which is exactly
            // the memory the reuse is supposed to save.
            await page.close().catch(() => undefined);
          }
        },
        (error) => {
          this.reportError(error, 'render');
          // A browser that died mid-render must not be reused: the next attempt
          // relaunches instead of failing forever.
          if (!browser.connected) this.browserPromise = null;
          throw new AppError(
            'PDF_UNAVAILABLE',
            503,
            'The report could not be rendered right now. Try again in a moment.',
          );
        },
      );
    });
  }

  async close(): Promise<void> {
    const pending = this.browserPromise;
    this.browserPromise = null;
    if (pending === null) return;

    const browser = await pending.catch(() => null);
    await browser?.close().catch(() => undefined);
  }

  /** The shared browser, launched on first use and relaunched after a crash. */
  private async browser(): Promise<Browser> {
    if (this.browserPromise !== null) {
      const existing = await this.browserPromise.catch(() => null);
      if (existing !== null && existing.connected) return existing;
      this.browserPromise = null;
    }

    const launched = this.launch();
    this.browserPromise = launched;
    return launched;
  }

  private launch(): Promise<Browser> {
    /**
     * An injected resolver owns the answer, including `null`.
     *
     * Not `?.() ?? search`: `null` from a resolver means "there is no browser", and
     * `??` would read that as "nothing was configured" and search anyway — which is
     * how the browser-less test rendered a document with the machine's Chrome.
     */
    const executablePath =
      this.options.resolveExecutable === undefined
        ? resolveBrowserExecutable({ configured: this.options.executablePath })
        : this.options.resolveExecutable();

    if (executablePath === null) {
      this.reportError(new Error('no Chromium-based browser was found'), 'resolve');
      throw new AppError('PDF_UNAVAILABLE', 503, 'PDF reports are not configured on this server.');
    }

    const launchTimeoutMs = this.options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;

    return withTimeout(
      launchTimeoutMs,
      async () => {
        // Imported here rather than at module load: a process that never renders a
        // report should not pay puppeteer's startup cost, and the tests that skip
        // browser coverage should not import it at all.
        const puppeteer = (await import('puppeteer-core')).default as PuppeteerNode;
        return puppeteer.launch({
          executablePath,
          headless: true,
          /**
           * A container has no namespaces to sandbox with, so Chrome's own sandbox
           * fails to start there; `--no-sandbox` is what makes the same code work
           * locally and in an image. The page below renders our own escaped HTML with
           * scripting disabled and loads nothing from the network, so the sandbox is
           * not the boundary protecting the data.
           */
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
          timeout: launchTimeoutMs,
        });
      },
      (error) => {
        this.reportError(error, 'launch');
        this.browserPromise = null;
        throw new AppError('PDF_UNAVAILABLE', 503, 'PDF reports are not available on this server.');
      },
    );
  }

  private reportError(error: unknown, context: string): void {
    this.options.onError?.(error, `pdf.${context}`);
  }
}
/**
 * Runs `work` with a deadline.
 *
 * The rejection is mapped by the caller (`onFailure`) so the transport sees a
 * stable code instead of whichever error Node happened to raise.
 */
async function withTimeout<T>(
  timeoutMs: number,
  work: () => Promise<T>,
  onFailure: (error: unknown) => never,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      work(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`pdf operation timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        // A pending timer keeps the process alive during shutdown.
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    return onFailure(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
