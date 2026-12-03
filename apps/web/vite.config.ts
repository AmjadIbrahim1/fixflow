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
     * Ten seconds, not the five-second default.
     *
     * These are component tests driven by `userEvent`, which types character by
     * character with a real event each time. The suite now spins up 34 files in
     * parallel on a laptop, and a dialog that takes 2.5 s alone can take 6 s while
     * thirty other files are rendering — a flaky timeout says nothing about the
     * product and everything about the machine.
     */
    testTimeout: 10_000,
  },
});
