import { expect, test } from '@playwright/test';

import { ACCOUNTS, uiLogin } from './support/demo';
/**
 * Journey 1 — sign in, and the two neighbouring states a person meets: a refused
 * password, and leaving on purpose.
 *
 * Each assertion is against the copy the interface renders, not against the
 * server's prose, because "the API said so" is not what the user reads.
 */
test.describe('signing in', () => {
  test('signs a resident in and reaches the dashboard', async ({ page }) => {
    await uiLogin(page, ACCOUNTS.resident);

    await expect(page).toHaveURL(/\/app\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('لوحة المتابعة');
  });

  test('refuses a wrong password without leaving the form', async ({ page }) => {
    /**
     * A stranger's address, not the resident's.
     *
     * The service answers identically for an unknown address (it is deliberately
     * not an account-existence oracle), and the login limiter is keyed by
     * address+email — so this negative case spends a bucket of its own instead of
     * eating into the resident's ten attempts.
     */
    const stranger = `unknown-${Date.now()}@example.test`;

    await page.goto('/login');
    await page.getByLabel('البريد الإلكتروني', { exact: true }).fill(stranger);
    await page.getByLabel('كلمة المرور', { exact: true }).fill('wrong-password-123');
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();

    await expect(page.getByRole('alert')).toContainText(
      'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
    );

    // The page stays put, so the typed address is still there to correct.
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel('البريد الإلكتروني', { exact: true })).toHaveValue(stranger);
  });
});

test.describe('signing out', () => {
  /**
   * A **fresh** sign-in, not the saved session.
   *
   * Signing out revokes the session in Redis. If this journey borrowed the shared
   * resident state, every later test that loads it would be signed out — the
   * suite would fail depending on file order. This costs one login attempt per
   * run and keeps the saved sessions alive.
   */
  test('signs out to the landing page', async ({ page }) => {
    await uiLogin(page, ACCOUNTS.resident);
    await page.getByRole('button', { name: 'تسجيل الخروج' }).click();

    // Signing out is an exit: the public page, not the form that asks for the
    // password again.
    await page.waitForURL((url) => url.pathname === '/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('كل طلب صيانة');
  });
});
