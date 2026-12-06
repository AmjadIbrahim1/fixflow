/**
 * Prerenders the landing page into `dist/index.html` (2026-12-06).
 *
 * The audit's bluntest finding: the built HTML was 2.7 KB of `<div id="root">` and
 * a script tag, so every crawler that does not execute JavaScript saw nothing —
 * no `h1`, no copy, no links. Google's renderer would eventually, social unfurlers
 * and most AI crawlers would not.
 *
 * The least complex fix for a one-page marketing site is to run the built bundle
 * once, in a real browser, and save what it produced. The app still boots on
 * `createRoot`; React replaces the prerendered tree on load, so there is no
 * hydration mismatch to negotiate and no server to run.
 *
 * It degrades rather than blocks: a machine without Chromium (a slim CI image)
 * logs one line and keeps the SPA shell, which is what it had before.
 */
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/**
 * The build is a browser bundle, so the API is not running anywhere the prerender
 * can reach it. These two answers are the ones an anonymous visitor gets from a
 * real deployment, and stubbing them is what lets the landing page render its
 * signed-out variant instead of an error boundary.
 */
function stubApi(path) {
  if (path.startsWith('/api/v1/auth/me')) return [401, { error: { code: 'SESSION_EXPIRED' } }];
  if (path.startsWith('/api/v1/demo/status')) return [404, { error: { code: 'NOT_FOUND' } }];
  return [404, { error: { code: 'NOT_FOUND' } }];
}

function serve() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      const [status, body] = stubApi(url.pathname);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    const file = normalize(join(DIST, url.pathname === '/' ? 'index.html' : url.pathname));
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      // SPA fallback, exactly like the host rewrite.
      const shell = await readFile(join(DIST, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(shell);
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function main() {
  if (process.env['PRERENDER'] === '0') {
    console.log('[prerender] skipped (PRERENDER=0)');
    return;
  }

  let chromium;
  try {
    ({ chromium } = await import('@playwright/test'));
  } catch {
    console.warn('[prerender] @playwright/test is unavailable; keeping the SPA shell');
    return;
  }

  const { server, port } = await serve();
  let browser;
  try {
    browser = await chromium.launch({
      args: process.env['CI'] === 'true' ? ['--no-sandbox'] : [],
    });
  } catch (error) {
    server.close();
    console.warn(
      `[prerender] no Chromium available (${error instanceof Error ? error.message.split('\n')[0] : 'unknown'}); keeping the SPA shell`,
    );
    return;
  }

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.waitForSelector('#root > *', { timeout: 30_000 });
    // One short settle: the landing renders synchronously once i18n resolves, and
    // this keeps a lazy route transition from being captured mid-flight.
    await page.waitForTimeout(500);

    const html = await page.content();
    if (!html.includes('<h1') || !html.includes('id="root"')) {
      console.warn('[prerender] the captured page has no <h1>; keeping the SPA shell');
      return;
    }
    await writeFile(join(DIST, 'index.html'), html, 'utf8');
    console.log(
      `[prerender] dist/index.html now carries the rendered landing page (${Math.round(html.length / 1024)} KiB)`,
    );
  } finally {
    await browser.close();
    server.close();
  }
}

await main();
