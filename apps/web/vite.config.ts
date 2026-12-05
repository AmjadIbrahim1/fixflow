import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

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
export default defineConfig({
  plugins: [react(), tailwindcss()],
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
    sourcemap: true,
    // Vercel/most hosts serve from a subpath-agnostic root; keep assets
    // relative so a deploy under any prefix works without a rebuild.
    assetsDir: 'assets',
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
});
