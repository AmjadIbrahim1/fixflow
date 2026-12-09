import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The dev server must answer on IPv4 as well as IPv6 (2026-12-04).
 *
 * Every verification, invitation and password-reset email contains a link built
 * from `WEB_PUBLIC_URL` — `http://127.0.0.1:5173` in development. Vite's default
 * `host: 'localhost'` resolves to `::1` on this machine, so the server listened
 * only on IPv6 and a click from a real inbox answered "This site can't be
 * reached / 127.0.0.1 refused to connect". The email cannot be corrected after it
 * was sent, so the server is what has to accept both address families.
 *
 * jsdom cannot bind a port, so this asserts the configuration that decides it —
 * the same approach `reduced-motion.test.ts` takes with the stylesheet. It is
 * deliberately narrow: `host: '::'` is the IPv6 wildcard and, with Node's
 * dual-stack sockets, it accepts IPv4 connections too. A `host: 'localhost'` or a
 * missing key is the regression.
 */
const config = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');

function serverBlock(): string {
  const start = config.indexOf('server: {');
  if (start === -1) throw new Error('vite.config.ts has no server block');

  // Braces inside the block are balanced; keep reading until the block closes.
  let depth = 0;
  for (let index = start + 'server: {'.length - 1; index < config.length; index += 1) {
    if (config[index] === '{') depth += 1;
    if (config[index] === '}') {
      depth -= 1;
      if (depth === 0) return config.slice(start, index + 1);
    }
  }

  throw new Error('vite.config.ts has an unterminated server block');
}

describe('dev server binding', () => {
  it('binds the wildcard address so 127.0.0.1 links resolve', () => {
    expect(serverBlock()).toMatch(/host:\s*'::'/);
  });

  it('does not fall back to the IPv6-only localhost default', () => {
    const block = serverBlock();

    expect(block).not.toMatch(/host:\s*'localhost'/);
    expect(block).not.toMatch(/host:\s*false/);
  });

  it('keeps the port every development link and the API allow-list expect', () => {
    expect(serverBlock()).toMatch(/port:\s*5173/);
    expect(serverBlock()).toMatch(/strictPort:\s*true/);
  });

  /**
   * Vite answers `403 Blocked request` to any Host it does not recognise, and its
   * default allow-list is `localhost` plus raw IPs. A browser on this machine
   * never sends another name, but a containerized client does: the Strix
   * penetration-test sandbox reached the dev server as
   * `host.docker.internal:5173` and got 403 before the app loaded, which made the
   * web target of the security scan untestable. Allowing exactly that host keeps
   * the DNS-rebinding guard for every other name.
   */
  it('accepts the container host a Docker-based scan or E2E run arrives as', () => {
    expect(serverBlock()).toMatch(/allowedHosts:\s*\[\s*'host\.docker\.internal'\s*\]/);
  });
});
