import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The deployed rewrite table (P13-T19).
 *
 * Found by opening the deployed demo, not by any unit test: `/` answered 200 and
 * every other path answered **404** at the edge, because `vercel.json` declared the
 * two API rewrites and nothing else. A Vite build is a single-page app — `/login`,
 * `/app/dashboard` and every refresh only exist in the client router — so without a
 * fallback the demo is usable from the landing page and nowhere else.
 *
 * The order matters and is asserted, because Vercel evaluates rewrites in order and
 * a catch-all placed first would swallow `/api` and `/socket.io` into `index.html`.
 */

// test/ → apps/web → apps → repository root, where the deployed config lives.
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')) as {
  rewrites: { source: string; destination: string }[];
};

describe('vercel.json rewrites', () => {
  it('sends the two proxied prefixes to the API before anything else', () => {
    expect(config.rewrites[0]?.source).toBe('/api/:path*');
    expect(config.rewrites[1]?.source).toBe('/socket.io/:path*');

    for (const rule of config.rewrites.slice(0, 2)) {
      expect(rule.destination.startsWith('https://')).toBe(true);
      expect(rule.destination.endsWith('/index.html')).toBe(false);
    }
  });

  it('falls back to the app shell so a deep link and a refresh resolve', () => {
    const last = config.rewrites.at(-1);

    expect(last?.source).toBe('/(.*)');
    expect(last?.destination).toBe('/index.html');
  });

  it('never rewrites a request to itself', () => {
    // A rule whose destination equals its source is an infinite rewrite, and Vercel
    // fails the deployment rather than the request.
    for (const rule of config.rewrites) {
      expect(rule.destination).not.toBe(rule.source);
    }
  });
});
