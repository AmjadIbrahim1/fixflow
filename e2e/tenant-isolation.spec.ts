import { expect, request as apiRequest, test } from '@playwright/test';

import { ACCOUNTS, activeTenant } from './support/demo';
import { STORAGE } from './support/sessions';

/**
 * Journey 7 — a tenant cannot be reached from another tenant.
 *
 * Asserted twice, because the two failures are different:
 *
 *  - **At the API**, where the boundary actually lives: an authenticated
 *    administrator sends their own origin id and gets their own data, then sends a
 *    tenant id that is not theirs and gets `404`. The tenant is never read from the
 *    request — the id in the path is checked against the session's membership, so
 *    "another tenant" and "no such tenant" are the same answer and the endpoint
 *    cannot be used to discover which ids exist.
 *  - **In the browser**, where a person would meet it: a request id outside the
 *    tenant renders the not-found screen rather than an empty detail view. A UI
 *    that said "no description" would leak the fact that the row exists.
 */
const FOREIGN_TENANT = '00000000-0000-7000-8000-0000000000ff';
const FOREIGN_REQUEST = '00000000-0000-7000-8000-0000000000fe';

test.describe('the API boundary', () => {
  test('refuses another tenant id even for an authenticated admin', async ({ baseURL }) => {
    const api = await apiRequest.newContext({
      baseURL,
      storageState: STORAGE.admin,
    });

    try {
      const tenantId = await activeTenant(api);

      const own = await api.get(`/api/v1/organizations/${tenantId}/properties?limit=1`);
      expect(own.status()).toBe(200);

      const foreign = await api.get(`/api/v1/organizations/${FOREIGN_TENANT}/properties?limit=1`);
      expect(foreign.status()).toBe(404);

      // The same path that serves the caller's tenant answers 404 for the other
      // one, which rules out "the list is simply empty" as the reason.
      const ownRequests = await api.get(
        `/api/v1/organizations/${tenantId}/maintenance-requests?limit=1`,
      );
      expect(ownRequests.status()).toBe(200);

      const foreignRequests = await api.get(
        `/api/v1/organizations/${FOREIGN_TENANT}/maintenance-requests?limit=1`,
      );
      expect(foreignRequests.status()).toBe(404);
    } finally {
      await api.dispose();
    }
  });
});

test.describe('the browser boundary', () => {
  test.use({ storageState: STORAGE.resident });

  test('shows not-found for a request outside the tenant', async ({ page }) => {
    await page.goto(`/app/requests/${FOREIGN_REQUEST}`);

    // The page's own not-found heading and the way back — not an error toast, and
    // not an empty description block that would confirm the row exists.
    await expect(page.getByRole('heading', { level: 1 })).toContainText('الطلب غير موجود');
    await expect(page.getByRole('link', { name: 'العودة إلى الطلبات' })).toBeVisible();
  });
});
