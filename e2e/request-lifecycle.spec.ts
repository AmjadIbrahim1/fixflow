import { expect, request as apiRequest, test } from '@playwright/test';

import { activeTenant, findTechnicianMember, uniqueTitle } from './support/demo';
import { STORAGE } from './support/sessions';

import type { APIRequestContext } from '@playwright/test';

/**
 * Journeys 2–6 — the vertical slice, in the order a person lives it.
 *
 * One file, run serially, because the journeys are steps of **one request**:
 * created by the resident, dispatched by the administrator, executed by the
 * technician, then read back by the resident. Splitting them across files would
 * need a side channel for the request id, and a suite whose order is expressed by
 * a file name (or a shared JSON file) is a suite that goes red when someone
 * renames a file.
 *
 * Roles come from the saved sessions (`support/sessions.ts`), not from a fresh
 * login per test: the product throttles logins at ten per address+email per
 * quarter hour, and a suite that re-authenticates six times is a suite that locks
 * itself out.
 *
 * The dispatcher step is driven over the **API, not a screen**: the product has no
 * dispatch UI yet — a recorded gap in `project.md` — while creating a work order
 * and assigning the technician are real endpoints, exercised with a real
 * administrator session. The technician and the requester then meet the result in
 * the browser.
 *
 * The request is created fresh on every run with a unique title, so the suite is
 * repeatable against a database that has already run it.
 */
test.describe.configure({ mode: 'serial' });

const title = uniqueTitle('تسريب مياه في المطبخ');
const description = 'تسريب مستمر تحت حوض المطبخ مع تجمع مياه على الأرض منذ الصباح.';
const workOrderTitle = uniqueTitle('إصلاح التسريب');

let requestId = '';
let requestCode = '';
let workOrderId = '';

/** An administrator-bound API context for the dispatch step. */
async function dispatcher(baseURL: string | undefined): Promise<APIRequestContext> {
  return apiRequest.newContext({ baseURL, storageState: STORAGE.admin });
}

test.describe('the requester raises a request', () => {
  test.use({ storageState: STORAGE.resident });

  test('files a request from the queue dialog', async ({ page }) => {
    await page.goto('/app/requests');

    await page.getByRole('button', { name: 'طلب جديد' }).click();

    /**
     * The controls are addressed by their **field name**, not by label text.
     *
     * The form's emergency checkbox is labelled "حالة طارئة — … يمكن للفريق اختيار
     * التصنيف لاحقًا", so `getByLabel('التصنيف')` matches it as well as the select,
     * and the required asterisk makes an exact label match fail. A name is the
     * contract the form and the API share; pinning the journey to it keeps the
     * journey honest when copy is reworded.
     */
    const form = page.getByRole('dialog');
    await form.locator('input[name="title"]').fill(title);
    await form.locator('textarea[name="description"]').fill(description);
    // Positional on purpose: the journey is "a request is filed against a property
    // and a category", not "the seed spells them this way".
    await form.locator('select[name="propertyId"]').selectOption({ index: 1 });
    await form.locator('select[name="categoryId"]').selectOption({ index: 1 });

    const [created] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith('/maintenance-requests') &&
          response.request().method() === 'POST',
      ),
      form.getByRole('button', { name: 'إنشاء', exact: true }).click(),
    ]);

    expect(created.status()).toBe(201);
    const body = (await created.json()) as { request: { id: string; code: string } };
    requestId = body.request.id;
    requestCode = body.request.code;

    // A code, not a database id, is what the person is given; it must look like
    // one and be unique per tenant.
    expect(requestCode).toMatch(/^REQ-\d{6,}$/);

    // The dialog closes and the queue shows the row without a manual reload.
    await expect(form).toBeHidden();
    await expect(page.getByText(title).first()).toBeVisible();
  });
});

test.describe('the dispatcher staffs the job', () => {
  test('creates a work order with a checklist and assigns the technician', async ({ baseURL }) => {
    const api = await dispatcher(baseURL);

    try {
      const tenantId = await activeTenant(api);
      const technicianMemberId = await findTechnicianMember(api, tenantId);

      const created = await api.post(
        `/api/v1/organizations/${tenantId}/maintenance-requests/${requestId}/work-orders`,
        { data: { title: workOrderTitle, tasks: ['إغلاق محبس المياه', 'فحص الوصلة'] } },
      );
      expect(created.status()).toBe(201);

      const createdBody = (await created.json()) as {
        workOrder: { id: string; tasks: unknown[] };
      };
      workOrderId = createdBody.workOrder.id;
      expect(createdBody.workOrder.tasks).toHaveLength(2);

      const assigned = await api.post(
        `/api/v1/organizations/${tenantId}/work-orders/${workOrderId}/assign`,
        { data: { memberId: technicianMemberId, role: 'lead' } },
      );
      expect(assigned.status()).toBe(200);

      const assignedBody = (await assigned.json()) as {
        workOrder: { assignments: Array<{ role: string }> };
      };
      expect(assignedBody.workOrder.assignments).toHaveLength(1);
      expect(assignedBody.workOrder.assignments[0]?.role).toBe('lead');

      // The parent is a consequence of its children, not something the dispatcher
      // wrote: assigning the lead is what moves the request to `assigned`.
      const detail = await api.get(
        `/api/v1/organizations/${tenantId}/maintenance-requests/${requestId}`,
      );
      expect(detail.status()).toBe(200);
      const detailBody = (await detail.json()) as { request: { status: string } };
      expect(detailBody.request.status).toBe('assigned');
    } finally {
      await api.dispose();
    }
  });
});

test.describe('the technician executes the job', () => {
  test.use({ storageState: STORAGE.technician });

  test('starts, ticks a step, logs time and completes', async ({ page }) => {
    await page.goto(`/app/work-orders/${workOrderId}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(workOrderTitle);

    await page.getByRole('button', { name: 'بدء العمل' }).click();
    await expect(page.getByText('جارٍ التنفيذ').first()).toBeVisible();

    // The checklist persists through the API; a controlled checkbox only shows
    // checked after the server confirms it.
    const firstStep = page.getByRole('checkbox').first();
    await firstStep.click();
    await expect(firstStep).toBeChecked();

    await page.getByLabel('الدقائق', { exact: true }).fill('45');
    await page.getByLabel('ما تم تنفيذه', { exact: true }).fill('تم تغيير الوصلة واختبار التسريب.');
    await page.getByRole('button', { name: 'إضافة سجل' }).click();
    await expect(page.getByText('45 دقيقة')).toBeVisible();

    await page.getByRole('button', { name: 'إنهاء العمل' }).click();
    await expect(page.getByText('مكتمل').first()).toBeVisible();
  });
});

test.describe('the requester reads the result', () => {
  test.use({ storageState: STORAGE.resident });

  test('sees the resolved status and the timeline', async ({ page }) => {
    await page.goto(`/app/requests/${requestId}`);

    await expect(page.getByRole('heading', { level: 1 })).toContainText(requestCode);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title);

    // Resolved because every work order completed; the requester did not move it.
    await expect(page.getByText('تم الحل').first()).toBeVisible();

    // The timeline is the requester's evidence that the work happened: it names
    // the dispatch, the execution, and the logged time in words, not codes.
    const timeline = page.getByTestId('timeline');
    await expect(timeline).toContainText('أُنشئ أمر العمل');
    await expect(timeline).toContainText('تم إسناد فني');
    await expect(timeline).toContainText('تغيّرت حالة أمر العمل');
    await expect(timeline).toContainText('تم تسجيل وقت');
  });
});
