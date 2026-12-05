import { existsSync, mkdirSync } from 'node:fs';

import { request as playwrightRequest } from '@playwright/test';

import { ACCOUNTS, DEMO_PASSWORD } from './demo';

/**
 * One signed-in state per demo role, written once and reused.
 *
 * The suite would otherwise sign the resident in half a dozen times per run, and
 * the product throttles logins at **ten per address+email per fifteen minutes**
 * (a real defence, covered by the API tests). A suite that spends that budget on
 * its own navigation would go red during a normal afternoon of re-runs and blame
 * the product for it.
 *
 * So: global setup signs each role in **once**, saves the cookie jar, and every
 * test that needs a session loads it. A later run validates the saved state with
 * `/auth/me` and reuses it when it is still live — a repeated `pnpm e2e` costs
 * zero login attempts. Only the sign-in journey itself performs a real login.
 *
 * The files live in `e2e/.auth/` (git-ignored): they contain session cookies for a
 * local demo tenant, and a committed cookie jar is the kind of secret that ends up
 * in a screenshot of the repository.
 */
const AUTH_DIR = 'e2e/.auth';

export type Role = keyof typeof ACCOUNTS;

export const STORAGE: Record<Role, string> = {
  admin: `${AUTH_DIR}/admin.json`,
  technician: `${AUTH_DIR}/technician.json`,
  resident: `${AUTH_DIR}/resident.json`,
};

async function ensureSession(role: Role, baseURL: string): Promise<void> {
  const path = STORAGE[role];

  // A saved session that still answers `/auth/me` is reused as-is. This is what
  // makes the second and third run of the day cost nothing.
  if (existsSync(path)) {
    const context = await playwrightRequest.newContext({ baseURL, storageState: path });
    try {
      const me = await context.get('/api/v1/auth/me');
      if (me.ok()) return;
    } finally {
      await context.dispose();
    }
  }

  const context = await playwrightRequest.newContext({ baseURL });
  try {
    const login = await context.post('/api/v1/auth/login', {
      data: { email: ACCOUNTS[role], password: DEMO_PASSWORD },
    });
    if (!login.ok()) {
      throw new Error(
        `Could not sign ${role} (${ACCOUNTS[role]}) in: ${login.status()}. ` +
          'Is the demo tenant seeded? Run: pnpm db:seed',
      );
    }
    await context.storageState({ path });
  } finally {
    await context.dispose();
  }
}

/** Creates or refreshes every role's state file. Called once by global setup. */
export async function ensureSessions(baseURL: string): Promise<void> {
  mkdirSync(AUTH_DIR, { recursive: true });
  for (const role of Object.keys(ACCOUNTS) as Role[]) {
    await ensureSession(role, baseURL);
  }
}
