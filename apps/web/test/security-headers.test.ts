import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { sourceMapsEnabled } from '../vite/sourcemap-policy';

/**
 * The web origin's security headers have three copies: `vercel.json` (the
 * hosted demo), the nginx template (the Docker image), and the deploy
 * documentation that tells an operator what to expect. nginx silently drops
 * inherited `add_header` directives inside a location that declares its own,
 * so the template repeats the set three times by necessity — this test is
 * what keeps the copies honest (P13-T18, F2 of the final audit).
 */
const ROOT = resolve(__dirname, '..', '..', '..');
const WEB = resolve(__dirname, '..');

const EXPECTED: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function vercelHeaders(): Map<string, string> {
  const document = JSON.parse(readFileSync(resolve(ROOT, 'vercel.json'), 'utf8')) as {
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  const rule = document.headers.find((entry) => entry.source === '/(.*)');
  expect(rule, 'vercel.json must declare a /(.*) headers rule').toBeDefined();
  return new Map(rule!.headers.map((header) => [header.key, header.value]));
}

function nginxHeaders(): Array<Map<string, string>> {
  const template = readFileSync(
    resolve(ROOT, 'infrastructure', 'docker', 'nginx.conf.template'),
    'utf8',
  );
  const blocks: Array<Map<string, string>> = [];
  let current: Map<string, string> | undefined;
  for (const line of template.split(/\r?\n/)) {
    const match = /^\s*add_header\s+(\S+)\s+"([^"]*)"\s+always;/.exec(line);
    if (match === null) continue;
    if (match[1] === 'Content-Security-Policy' || current === undefined) {
      current = new Map();
      blocks.push(current);
    }
    current.set(match[1]!, match[2]!);
  }
  return blocks;
}

describe('web security headers', () => {
  const vercel = vercelHeaders();
  const csp = vercel.get('Content-Security-Policy') ?? '';

  it('declares every header on the hosted origin', () => {
    for (const [key, value] of Object.entries(EXPECTED)) {
      expect(vercel.get(key), key).toBe(value);
    }
    expect(csp).not.toBe('');
  });

  it('locks the policy down to same-origin scripts and frames', () => {
    const directives = new Map(
      csp.split(';').map((part) => {
        const [name, ...rest] = part.trim().split(/\s+/);
        return [name!, rest] as const;
      }),
    );
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('script-src')).toEqual(["'self'"]);
    expect(directives.get('object-src')).toEqual(["'none'"]);
    expect(directives.get('frame-ancestors')).toEqual(["'none'"]);
    expect(directives.get('base-uri')).toEqual(["'self'"]);
    expect(directives.get('form-action')).toEqual(["'self'"]);
    // Same-origin websockets are covered by 'self' under CSP3; Sentry's ingest
    // hosts are the only third-party connections the app makes.
    expect(directives.get('connect-src')).toEqual([
      "'self'",
      'https://*.ingest.sentry.io',
      'https://*.ingest.us.sentry.io',
      'https://*.ingest.de.sentry.io',
    ]);
  });

  it('ships the identical policy from nginx, in every block that sets headers', () => {
    const blocks = nginxHeaders();
    // server, /assets/, and = /index.html. A fourth copy means a new block was
    // added without repeating the set, which is the bug this test exists for.
    expect(blocks).toHaveLength(3);
    for (const block of blocks) {
      expect(block.get('Content-Security-Policy')).toBe(csp);
      for (const [key, value] of Object.entries(EXPECTED)) {
        expect(block.get(key), key).toBe(value);
      }
    }
  });

  it('never serves a source map from the nginx image', () => {
    const template = readFileSync(
      resolve(ROOT, 'infrastructure', 'docker', 'nginx.conf.template'),
      'utf8',
    );
    expect(template).toMatch(/location ~\* \\.map\$ \{\s*return 404;/);
    // A regex location is evaluated before the /assets/ prefix, so the 404 also
    // covers builds that were made with SOURCE_MAPS=true.
    expect(template.indexOf('location ~* \\.map$')).toBeLessThan(
      template.indexOf('location /assets/'),
    );
  });

  it('keeps index.html free of inline scripts so script-src can forbid them', () => {
    const html = readFileSync(resolve(WEB, 'index.html'), 'utf8');
    // Prose inside an HTML comment names `<script src>`; only real tags count.
    const markup = html.replace(/<!--[\s\S]*?-->/g, '');
    const scripts = [...markup.matchAll(/<script\b([^>]*)>/g)].map((match) => match[1] ?? '');
    expect(scripts.length).toBeGreaterThan(0);
    for (const attributes of scripts) {
      expect(attributes).toMatch(/\bsrc=/);
    }
    expect(html).toContain('src="/theme-init.js"');
    // The pre-paint file is a static asset copied by Vite; an empty or missing
    // file would silently restore the theme flash.
    expect(statSync(resolve(WEB, 'public', 'theme-init.js')).size).toBeGreaterThan(200);
  });

  it('does not publish source maps from a default build', () => {
    expect(sourceMapsEnabled({})).toBe(false);
    expect(sourceMapsEnabled({ SOURCE_MAPS: 'false' })).toBe(false);
    expect(sourceMapsEnabled({ SOURCE_MAPS: '1' })).toBe(false);
    expect(sourceMapsEnabled({ SOURCE_MAPS: 'true' })).toBe(true);

    // The policy is only worth anything if the config actually asks it.
    const config = readFileSync(resolve(WEB, 'vite.config.ts'), 'utf8');
    expect(config).toContain('sourcemap: sourceMapsEnabled()');
    expect(config).not.toMatch(/sourcemap:\s*true/);
  });
});
