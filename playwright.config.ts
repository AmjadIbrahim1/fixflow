import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration (P12-T4).
 *
 * The suite drives the **real** stack — the Vite dev server on 5173 proxying
 * `/api` to Express on 4000, PostgreSQL, and Redis — against the demo tenant
 * created by `pnpm db:seed`. Nothing is mocked: a journey that passes here passed
 * in a browser talking to the product.
 *
 * Three choices worth naming:
 *
 *  - **`workers: 1` and `fullyParallel: false`.** The seven journeys share one
 *    seeded tenant and one request that moves through roles. Two workers would
 *    race on the same request counters and the same technician queue, and a green
 *    run would depend on timing rather than on the product.
 *  - **`retries: 0` locally, `1` in CI.** A retry hides a flake from the person
 *    running it; CI gets one because a container can be slow to settle. The trace
 *    from a failure is kept, so a red is diagnosable rather than mysterious.
 *  - **No `webServer` block.** The API, worker, and database are started by the
 *    compose stack and the two dev servers (README), not by Playwright. Starting
 *    them here would hide the readiness problem P12-T4 is meant to surface; the
 *    global setup waits and fails with the command to run.
 */
const baseURL = process.env['E2E_BASE_URL'] ?? 'http://127.0.0.1:5173';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    /**
     * The product defaults to Arabic; the journeys assert the Arabic copy a user
     * in Cairo actually meets. The locale here only fixes the browser's own
     * formatting (dates, numbers), never the app's language — that comes from the
     * persisted store.
     */
    locale: 'ar-EG',
    timezoneId: 'Africa/Cairo',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
