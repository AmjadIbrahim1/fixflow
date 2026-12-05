import { request as playwrightRequest } from '@playwright/test';

import { ACCOUNTS, DEMO_PASSWORD } from './support/demo';
import { ensureSessions } from './support/sessions';

/**
 * Waits for the stack, proves the demo tenant exists, and prepares sessions.
 *
 * The suite cannot run against a stack that is not up, and it cannot run against
 * an empty database: every journey signs in as a seeded account. Failing here with
 * the commands that fix it is more useful than a wall of "element not found"
 * forty seconds later.
 *
 * The seed is **not** run automatically. `pnpm db:seed` writes to whichever
 * database `DATABASE_URL` names, and a test runner that seeds on its own is the
 * kind of convenience that eventually writes demo data into a shared environment.
 */
const API_URL = process.env['E2E_API_URL'] ?? 'http://127.0.0.1:4000';
const WEB_URL = process.env['E2E_BASE_URL'] ?? 'http://127.0.0.1:5173';

async function waitFor(url: string, what: string, timeoutMs = 60_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response';

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
      lastError = `${response.status} ${response.statusText}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(
    `${what} did not answer at ${url} within ${timeoutMs / 1000}s (last: ${lastError}).\n` +
      'Start the stack first:\n' +
      '  pnpm infra:up\n' +
      '  pnpm db:migrate\n' +
      '  pnpm db:seed\n' +
      '  pnpm -C apps/api dev   # :4000\n' +
      '  pnpm -C apps/worker dev\n' +
      '  pnpm -C apps/web dev   # :5173',
  );
}

export default async function globalSetup(): Promise<void> {
  await waitFor(`${API_URL}/health/ready`, 'The API readiness probe');

  // The demo tenant may have been deleted between runs; a sign-in is the cheapest
  // proof that the seed is present and the password still matches.
  const probe = await playwrightRequest.newContext({ baseURL: WEB_URL });
  try {
    const login = await probe.post('/api/v1/auth/login', {
      data: { email: ACCOUNTS.admin, password: DEMO_PASSWORD },
    });

    if (!login.ok()) {
      throw new Error(
        `The demo tenant is missing: ${ACCOUNTS.admin} answered ${login.status()}.\n` +
          'Create it with: pnpm db:seed',
      );
    }
  } finally {
    await probe.dispose();
  }

  await ensureSessions(WEB_URL);
}
