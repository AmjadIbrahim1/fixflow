import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

import { seoPlugin } from './seo/plugin';
import { sourceMapsEnabled } from './vite/sourcemap-policy';

/**
 * Vite configuration.
 *
 * The dev proxy is load-bearing, not a convenience: the session cookie is
 * `SameSite=Lax`, so it is only sent on same-site requests. Proxying `/api`
 * through the dev server keeps the browser talking to a single origin, which
 * means the cookie works in development exactly as it will behind the
 * production host rewrite. Without it, every authenticated request would fail
 * locally with a cookie the browser silently drops.
 */
/**
 * The public origin used in canonical URLs, Open Graph tags and the sitemap.
 *
 * Read from the environment (or the repository `.env`) and **never defaulted**: a
 * canonical pointing at a guessed domain is a worse signal than none, so the SEO
 * plugin warns and omits the absolute URLs when this is missing. Set it in the
 * deployment build: `SEO_SITE_URL=https://your.domain`.
 */
function seoOptions(mode: string): { siteUrl: string | undefined } {
  const env = loadEnv(mode, process.cwd(), '');
  return { siteUrl: process.env['SEO_SITE_URL'] ?? env['SEO_SITE_URL'] };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), seoPlugin(seoOptions(mode))],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    /**
     * Listen on both address families, not just `localhost`.
     *
     * The default is `localhost`, which Node resolves to `::1` on this machine —
     * so the dev server answered only on IPv6 and a link to `http://127.0.0.1:5173`
     * (which is what `WEB_PUBLIC_URL` puts in every verification and password-reset
     * email) was refused with a bare "This site can't be reached". Emails cannot be
     * edited after they are sent, so the server is what has to accept both: `::`
     * is the IPv6 wildcard and, with Node's default dual-stack sockets on Windows
     * and Linux, it accepts IPv4 connections as well.
     */
    host: '::',
    /**
     * Vite's dev server answers only to `localhost` and raw IPs by default; any
     * other `Host` header gets a 403 "Blocked request". A browser on this machine
     * never sends one, but a containerized tool (the penetration-test sandbox, a
     * headless scan, a Docker-based E2E runner) reaches the server as
     * `host.docker.internal`, so the UI it is meant to test answers 403 before
     * the app is ever loaded. Allowing that one host keeps the dev server's
     * DNS-rebinding protection for every other name.
     */
    allowedHosts: ['host.docker.internal'],
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: process.env['VITE_API_PROXY_TARGET'] ?? 'http://127.0.0.1:4000',
        changeOrigin: false,
      },
      /**
       * The realtime channel (P8-T4).
       *
       * Socket.IO lives at its own path, not under `/api`, so it needs its own
       * entry. `ws: true` is the whole point: the HTTP polling fallback would
       * work without it, but the websocket upgrade would be refused and every
       * connection would degrade to long polling forever.
       *
       * Proxying it also keeps the handshake same-origin in development, which is
       * how it will run in production behind the host rewrite — so a CORS problem
       * cannot appear for the first time in production.
       */
      '/socket.io': {
        target: process.env['VITE_API_PROXY_TARGET'] ?? 'http://127.0.0.1:4000',
        changeOrigin: false,
        ws: true,
      },
      // Probes are not proxied: the frontend never calls them, and a health
      // check that hits the API through the web server would be misleading.
    },
  },
  build: {
    /**
     * No source maps in a published build (P13-T18, F1 of the final audit).
     * Local debugging opts back in with `SOURCE_MAPS=true`; the policy and the
     * reason live in `vite/sourcemap-policy.ts`.
     */
    sourcemap: sourceMapsEnabled(),
    // Vercel/most hosts serve from a subpath-agnostic root; keep assets
    // relative so a deploy under any prefix works without a rebuild.
    assetsDir: 'assets',
    rollupOptions: {
      output: {
        /**
         * Vendor chunks, split by what a visitor actually needs (2026-12-06).
         *
         * Before this, Rollup hoisted every module shared by two lazy routes into
         * the **entry** chunk — the socket client, the Sentry-free icon set, the
         * table library — so the landing page downloaded code that only the
         * dashboard uses. Naming the groups here lets each lazy route pull its own
         * dependency at the moment it needs it, while React and the router stay in
         * the entry because the first paint cannot happen without them.
         */
        manualChunks(id: string) {
          // An app module first: the reporter is reached only through a dynamic
          // import, and Rollup merged it back into the entry when it had no chunk
          // of its own — which put the whole Sentry SDK on the landing page.
          if (id.includes('/src/lib/sentry.ts')) return 'sentry-reporter';
          if (!id.includes('node_modules')) return undefined;
          // Only the groups that must not be hoisted are named. Everything else
          // returns `undefined` so Rollup keeps splitting by real dependency:
          // naming a catch-all "vendor" chunk collected the chart library (207
          // modules) into it, and the entry imported that chunk for `clsx`.
          if (id.includes('@sentry')) return 'sentry';
          if (/(socket\.io|engine\.io)/.test(id)) return 'realtime';
          if (id.includes('lucide-react')) return 'icons';
          if (id.includes('i18next')) return 'i18n';
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.{ts,tsx}'],
    css: false,
    restoreMocks: true,
    /**
     * Twenty seconds, not the five-second default and not the ten it replaced.
     *
     * These are component tests driven by `userEvent`, which types character by
     * character with a real event each time. The suite spins up 40+ files in
     * parallel on a laptop, and when `pnpm test` runs the API's 63 database
     * integration files on the same cores a dialog that takes 2.5 s alone can take
     * 12 s. That produced a real red on 2026-12-04 — `preventive.test.tsx >
     * creates a schedule through the dialog` timed out at exactly 10 s while the
     * same file passed in 3 s when the web package ran alone. A flaky timeout
     * says nothing about the product and everything about the machine, so the
     * budget is doubled; every assertion inside the test is unchanged.
     */
    testTimeout: 20_000,
  },
}));
