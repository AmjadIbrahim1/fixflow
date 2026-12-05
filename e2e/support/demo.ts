import { expect } from '@playwright/test';

import type { APIRequestContext, Page } from '@playwright/test';

/**
 * The demo tenant, as the journeys meet it (P13-T6 seed).
 *
 * The password is public on purpose: these are local demo accounts in a seeded
 * database, and the seed refuses to run against production. Repeating the
 * addresses here rather than importing the server-side seed keeps the E2E suite
 * runnable without the database package's toolchain.
 *
 * `admin` is the dispatcher in the journeys: creating and assigning a work order
 * needs `request.assign`, and the shipped `manager` role has it too — the admin is
 * used because the technician roster (`member.manage`) is an administrator
 * capability, and one session that can do both is one fewer login.
 */
export const DEMO_PASSWORD = 'FixFlow!Demo2026';

export const ACCOUNTS = {
  admin: 'admin@nile.demo',
  technician: 'tech@nile.demo',
  resident: 'resident@nile.demo',
} as const;

/**
 * Signs in through the real form.
 *
 * The password locator is `exact: true` for a reason that has already bitten: the
 * reveal control beside the field is named "إظهار كلمة المرور", so a substring
 * lookup would match the button as well as the input.
 */
export async function uiLogin(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('البريد الإلكتروني', { exact: true }).fill(email);
  await page.getByLabel('كلمة المرور', { exact: true }).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'تسجيل الدخول' }).click();

  await page.waitForURL((url) => url.pathname.startsWith('/app'));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

/** The organization the session is acting in. */
export async function activeTenant(request: APIRequestContext): Promise<string> {
  const response = await request.get('/api/v1/auth/me');
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { activeTenantId: string };
  return body.activeTenantId;
}

/**
 * The technician's membership id, which is what an assignment names.
 *
 * Read from the roster rather than hard-coded: the seed's ids are stable, but a
 * test that copies them is a test that breaks when the seed is regenerated, and
 * the failure would look like a dispatch bug.
 */
export async function findTechnicianMember(
  request: APIRequestContext,
  tenantId: string,
): Promise<string> {
  const response = await request.get(`/api/v1/organizations/${tenantId}/members?limit=100`);
  expect(response.status()).toBe(200);

  const body = (await response.json()) as {
    members: Array<{ membershipId: string; email: string }>;
  };
  const technician = body.members.find((member) => member.email === ACCOUNTS.technician);
  if (technician === undefined) {
    throw new Error(`The roster has no ${ACCOUNTS.technician}; re-run pnpm db:seed.`);
  }
  return technician.membershipId;
}

/** A title unique per run, so a repeated run never matches yesterday's row. */
export function uniqueTitle(prefix: string): string {
  const stamp = new Date().toISOString().slice(11, 19).replaceAll(':', '');
  return `${prefix} ${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}
