import { createHash, randomUUID } from 'node:crypto';

import {
  invoiceLines,
  invoices,
  maintenanceRequests,
  nextInvoiceNumber,
  organizationMembers,
  organizations,
  payments,
  properties,
  units,
  users,
  vendorQuotes,
  vendors,
  withTenant,
  workLogs,
  workOrders,
  type Database,
  type Transaction,
} from '@fixflow/db';
import {
  AppError,
  DEFAULT_LOCALE,
  assertInvoiceTransition,
  assertPaymentWithinBalance,
  computeInvoiceTotals,
  invoicePdfObjectKey,
  invoiceStatusForPayments,
  minorUnitsToMoney,
  moneyToMinorUnits,
  type Locale,
  type StorageDriver,
} from '@fixflow/shared';
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import { DEFAULT_PAGE_SIZE, decodeCursor, paginate } from '../../lib/cursor.js';
import { conflictOn, notFound } from '../../lib/tenant-rows.js';
import { recordEvent } from '../maintenance/activity.js';

import { renderInvoiceDocument } from './invoice-pdf.js';

import type { PdfRenderer } from '../../lib/pdf-browser.js';
import type { TenantScope } from '../../lib/tenant-scope.js';
import type {
  CreateInvoiceRequest,
  Invoice,
  InvoiceDetail,
  InvoiceListQuery,
  InvoiceListResponse,
  InvoicePaymentResponse,
  InvoiceResponse,
  IssueInvoiceRequest,
  Payment,
  RecordPaymentRequest,
  UpdateInvoiceRequest,
  VoidInvoiceRequest,
} from '@fixflow/contracts';
import type { SQL } from 'drizzle-orm';

/**
 * Billing (P11-T2), and the four safeguards the instruction file added.
 *
 *  - **Overpayment is refused, not netted.** The invoice row is locked, the other
 *    receipts are summed, and the new payment is compared with what remains. The
 *    database repeats the rule in a trigger, so two concurrent requests cannot
 *    both pass a stale read.
 *  - **Every payment records who, when, and by which method.** The actor comes
 *    from the session (`scope.membershipId`), never from the body; `receivedAt`
 *    is when the money arrived and `createdAt` is when it was recorded.
 *  - **Issued invoices are frozen.** This service has no general edit after
 *    issue: the only correction path is `void` with a reason and a replacement
 *    invoice. The database enforces the same freeze on the money fields and lines.
 *  - **The issue PDF is a snapshot.** It is rendered once, hashed, and stored;
 *    downloads serve those bytes. A template or status change later cannot alter
 *    a document that was already handed out.
 *
 * Invoice numbers are allocated at creation (`INV-000001`), not at issue, so a
 * number that exists in a draft is never handed to a different bill later.
 */
export interface BillingServiceOptions {
  db: Database;
  renderer: PdfRenderer;
  storage: StorageDriver;
  now?: () => Date;
}

interface InvoiceBaseRow {
  id: string;
  invoiceNumber: string;
  workOrderId: string;
  workOrderTitle: string;
  requestId: string;
  requestCode: string;
  requestTitle: string;
  propertyName: string;
  unitLabel: string | null;
  currency: string;
  status: string;
  subtotal: string;
  tax: string;
  total: string;
  taxRateBasisPoints: number;
  issuedAt: Date | null;
  dueAt: Date | null;
  voidedAt: Date | null;
  voidReason: string | null;
  version: number;
  createdByMemberId: string;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const invoiceBaseSelection = {
  id: invoices.id,
  invoiceNumber: invoices.invoiceNumber,
  workOrderId: invoices.workOrderId,
  workOrderTitle: workOrders.title,
  requestId: workOrders.requestId,
  requestCode: maintenanceRequests.code,
  requestTitle: maintenanceRequests.title,
  propertyName: properties.name,
  unitLabel: units.label,
  currency: invoices.currency,
  status: invoices.status,
  subtotal: invoices.subtotal,
  tax: invoices.tax,
  total: invoices.total,
  taxRateBasisPoints: invoices.taxRateBasisPoints,
  issuedAt: invoices.issuedAt,
  dueAt: invoices.dueAt,
  voidedAt: invoices.voidedAt,
  voidReason: invoices.voidReason,
  version: invoices.version,
  createdByMemberId: invoices.createdByMemberId,
  createdByName: users.name,
  createdAt: invoices.createdAt,
  updatedAt: invoices.updatedAt,
};

interface LockedInvoice {
  id: string;
  invoiceNumber: string;
  status: string;
  total: string;
  currency: string;
  taxRateBasisPoints: number;
  dueAt: Date | null;
  version: number;
  requestId: string;
}

export class BillingService {
  private readonly db: Database;
  private readonly renderer: PdfRenderer;
  private readonly storage: StorageDriver;
  private readonly clock: () => Date;
  /**
   * One issue attempt per invoice at a time in this process. The version check
   * is the authority; this only prevents a second request from rendering a PDF
   * that is guaranteed to lose the race. Cross-instance attempts still render
   * and are rejected by the version/status check.
   */
  private readonly issuing = new Map<string, Promise<unknown>>();

  constructor(options: BillingServiceOptions) {
    this.db = options.db;
    this.renderer = options.renderer;
    this.storage = options.storage;
    this.clock = options.now ?? (() => new Date());
  }

  /** Invoices, newest first, with the filters the screen offers. */
  async list(scope: TenantScope, query: InvoiceListQuery): Promise<InvoiceListResponse> {
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;
    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);

    return withTenant(this.db, scope.tenantId, async (tx) => {
      const filters: SQL[] = [eq(invoices.tenantId, scope.tenantId)];

      if (query.status !== undefined) filters.push(eq(invoices.status, query.status));
      if (query.workOrderId !== undefined) {
        filters.push(eq(invoices.workOrderId, query.workOrderId));
      }
      if (query.q !== undefined) {
        const pattern = `%${escapeLike(query.q)}%`;
        filters.push(
          or(
            ilike(invoices.invoiceNumber, pattern),
            ilike(workOrders.title, pattern),
            ilike(maintenanceRequests.code, pattern),
            ilike(maintenanceRequests.title, pattern),
          ) as SQL,
        );
      }
      if (cursor !== null) {
        filters.push(
          sql`(${invoices.createdAt} < ${cursor.t}::timestamptz
            or (${invoices.createdAt} = ${cursor.t}::timestamptz
              and ${invoices.id} < ${cursor.i}::uuid))`,
        );
      }

      const rows = await this.baseQuery(tx)
        .where(and(...filters))
        .orderBy(desc(invoices.createdAt), desc(invoices.id))
        .limit(limit + 1);

      const page = rows.slice(0, limit);
      const paid = await this.paidByInvoice(
        tx,
        scope.tenantId,
        page.map((row) => row.id),
      );
      const lineCounts = await this.lineCountByInvoice(
        tx,
        scope.tenantId,
        page.map((row) => row.id),
      );

      return paginate(rows, limit, (row) =>
        this.summary(row, paid.get(row.id) ?? '0.00', lineCounts.get(row.id) ?? 0),
      );
    });
  }

  /** One invoice with its lines and receipts. */
  async get(scope: TenantScope, invoiceId: string): Promise<InvoiceResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => ({
      invoice: await this.detailTx(tx, scope, invoiceId),
    }));
  }

  /** Creates a draft from a completed work order, prefilled when no lines are sent. */
  async create(scope: TenantScope, input: CreateInvoiceRequest): Promise<InvoiceResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const [order] = await tx
        .select({
          id: workOrders.id,
          requestId: workOrders.requestId,
          title: workOrders.title,
          status: workOrders.status,
        })
        .from(workOrders)
        .where(
          and(
            eq(workOrders.tenantId, scope.tenantId),
            eq(workOrders.id, input.workOrderId),
            isNull(workOrders.deletedAt),
          ),
        );

      if (!order) throw notFound('أمر العمل غير موجود.');
      if (order.status !== 'completed') {
        throw new AppError('CONFLICT', 409, 'لا يمكن إصدار فاتورة إلا لأمر عمل مكتمل.');
      }

      const [live] = await tx
        .select({ id: invoices.id })
        .from(invoices)
        .where(
          and(
            eq(invoices.tenantId, scope.tenantId),
            eq(invoices.workOrderId, order.id),
            ne(invoices.status, 'void'),
          ),
        );

      if (live) {
        throw new AppError('CONFLICT', 409, 'هذا الأمر له فاتورة سارية بالفعل.');
      }

      const lines =
        input.lines ?? (await this.prefillLines(tx, scope.tenantId, order.id, order.title));
      const totals = computeInvoiceTotals(
        lines.map((line) => line.amount),
        input.taxRateBasisPoints,
      );
      const invoiceNumber = await nextInvoiceNumber(tx, scope.tenantId);

      let created: { id: string } | undefined;
      try {
        [created] = await tx
          .insert(invoices)
          .values({
            tenantId: scope.tenantId,
            invoiceNumber,
            workOrderId: order.id,
            createdByMemberId: scope.membershipId,
            subtotal: totals.subtotal,
            tax: totals.tax,
            total: totals.total,
            taxRateBasisPoints: input.taxRateBasisPoints,
            ...(input.dueAt === undefined ? {} : { dueAt: new Date(input.dueAt) }),
          })
          .returning({ id: invoices.id });
      } catch (error) {
        throw conflictOn(error, 'workOrderId', 'هذا الأمر له فاتورة سارية بالفعل.');
      }

      if (!created) throw new Error('billing.create: insert returned no invoice');
      await this.insertLines(tx, scope.tenantId, created.id, lines);
      await recordEvent(tx, scope, order.requestId, 'invoice_created', {
        visibility: 'internal',
        invoiceId: created.id,
        invoiceNumber,
        workOrderId: order.id,
        total: totals.total,
        currency: 'EGP',
      });

      return { invoice: await this.detailTx(tx, scope, created.id) };
    });
  }

  /** Edits a draft only: lines, tax rate, due date, under optimistic locking. */
  async update(
    scope: TenantScope,
    invoiceId: string,
    input: UpdateInvoiceRequest,
  ): Promise<InvoiceResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.lockInvoice(tx, scope, invoiceId);
      this.assertVersion(existing.version, input.version);

      if (existing.status !== 'draft') {
        throw new AppError(
          'INVOICE_ALREADY_ISSUED',
          409,
          'لا يمكن تعديل فاتورة صادرة؛ ألغِها وأصدر بديلة.',
        );
      }

      const currentAmounts = await this.lineAmounts(tx, scope.tenantId, invoiceId);
      const lines = input.lines;
      if (lines !== undefined) {
        await tx
          .delete(invoiceLines)
          .where(
            and(eq(invoiceLines.tenantId, scope.tenantId), eq(invoiceLines.invoiceId, invoiceId)),
          );
        await this.insertLines(tx, scope.tenantId, invoiceId, lines);
      }

      const amounts = lines?.map((line) => line.amount) ?? currentAmounts;
      const taxRate = input.taxRateBasisPoints ?? existing.taxRateBasisPoints;
      const totals = computeInvoiceTotals(amounts, taxRate);
      const dueAt =
        input.dueAt === undefined
          ? existing.dueAt
          : input.dueAt === null
            ? null
            : new Date(input.dueAt);

      await tx
        .update(invoices)
        .set({
          subtotal: totals.subtotal,
          tax: totals.tax,
          total: totals.total,
          taxRateBasisPoints: taxRate,
          dueAt,
          version: existing.version + 1,
          updatedAt: this.clock(),
        })
        .where(and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)));

      return { invoice: await this.detailTx(tx, scope, invoiceId) };
    });
  }

  /** Issues a draft: renders + stores the snapshot, then freezes the invoice. */
  async issue(
    scope: TenantScope,
    invoiceId: string,
    input: IssueInvoiceRequest,
  ): Promise<InvoiceResponse> {
    const key = `${scope.tenantId}:${invoiceId}`;
    const prior = this.issuing.get(key);
    const attempt = (prior ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.issueOnce(scope, invoiceId, input));
    this.issuing.set(key, attempt);
    try {
      return await attempt;
    } finally {
      if (this.issuing.get(key) === attempt) this.issuing.delete(key);
    }
  }

  private async issueOnce(
    scope: TenantScope,
    invoiceId: string,
    input: IssueInvoiceRequest,
  ): Promise<InvoiceResponse> {
    /**
     * Render outside the transaction. Chromium launch/render is slow and the
     * shared pool is small; holding a checked-out client (and the invoice row
     * lock) across it let a handful of PDF requests starve every other tenant.
     * The write is a second, short transaction with a fresh version lock.
     */
    const prepared = await withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.lockInvoice(tx, scope, invoiceId);
      this.assertVersion(existing.version, input.version);

      if (existing.status !== 'draft') {
        throw new AppError('INVOICE_ALREADY_ISSUED', 409, 'الفاتورة صادرة بالفعل.');
      }

      const detail = await this.detailTx(tx, scope, invoiceId);
      if (detail.lines.length === 0 || moneyToMinorUnits(detail.total) <= 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          'لا يمكن إصدار فاتورة بلا بنود أو بإجمالي صفر.',
          [{ path: 'lines', message: 'at least one priced line is required' }],
        );
      }

      const now = this.clock();
      const dueAt = input.dueAt === undefined ? existing.dueAt : new Date(input.dueAt);
      if (dueAt !== null && dueAt < now) {
        throw new AppError('VALIDATION_ERROR', 400, 'تاريخ الاستحقاق لا يسبق تاريخ الإصدار.', [
          { path: 'dueAt', message: 'dueAt must not be before the issue time' },
        ]);
      }

      const [tenant] = await tx
        .select({ name: organizations.name, timeZone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, scope.tenantId));

      const locale: Locale = input.lang ?? DEFAULT_LOCALE;
      /**
       * The document is rendered from the state the invoice is **about to have**,
       * not the draft row it still is. Rendering `detail` directly printed the
       * Draft badge and "Not issued yet" on the invoice that was being issued
       * (edgeCases Q109): the bytes were immutable but contradicted the number
       * they carried. The snapshot is explicit so a future status change cannot
       * leak into it either.
       */
      const issueSnapshot: InvoiceDetail = {
        ...detail,
        status: 'issued',
        issuedAt: now.toISOString(),
        dueAt: dueAt === null ? null : dueAt.toISOString(),
      };
      const document = renderInvoiceDocument({
        organizationName: tenant?.name ?? '',
        timeZone: tenant?.timeZone ?? 'Africa/Cairo',
        locale,
        generatedAt: now,
        invoice: issueSnapshot,
      });

      return { version: existing.version, detail, now, dueAt, document };
    });

    const body = await this.renderer.render(prepared.document.html, {
      format: 'A4',
      landscape: false,
      footerTemplate: prepared.document.footerTemplate,
    });

    // A per-attempt key: a concurrent issue must not overwrite a snapshot that
    // another transaction already committed, and a failed second write deletes
    // only its own object.
    const key = `${invoicePdfObjectKey(scope.tenantId, invoiceId).replace(/\.pdf$/u, '')}-${randomUUID()}.pdf`;
    const hash = createHash('sha256').update(body).digest('hex');
    await this.storage.put(key, body);

    try {
      return await withTenant(this.db, scope.tenantId, async (tx) => {
        const again = await this.lockInvoice(tx, scope, invoiceId);
        this.assertVersion(again.version, prepared.version);
        if (again.status !== 'draft') {
          throw new AppError('INVOICE_ALREADY_ISSUED', 409, 'الفاتورة صادرة بالفعل.');
        }

        await tx
          .update(invoices)
          .set({
            status: 'issued',
            issuedAt: prepared.now,
            dueAt: prepared.dueAt,
            issuedPdfKey: key,
            issuedPdfHash: hash,
            issuedPdfByteSize: body.byteLength,
            issuedPdfCreatedAt: prepared.now,
            version: again.version + 1,
            updatedAt: prepared.now,
          })
          .where(and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)));

        await recordEvent(tx, scope, prepared.detail.requestId, 'invoice_issued', {
          visibility: 'internal',
          invoiceId,
          invoiceNumber: prepared.detail.invoiceNumber,
          total: prepared.detail.total,
          currency: prepared.detail.currency,
          pdfHash: hash,
        });

        return { invoice: await this.detailTx(tx, scope, invoiceId) };
      });
    } catch (error) {
      // The write rolled back (or lost a race); remove this attempt's object.
      await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }

  /** Records a receipt, derives the status, and refuses an overpayment. */
  async recordPayment(
    scope: TenantScope,
    invoiceId: string,
    input: RecordPaymentRequest,
  ): Promise<InvoicePaymentResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.lockInvoice(tx, scope, invoiceId);

      if (existing.status !== 'issued' && existing.status !== 'partially_paid') {
        throw new AppError(
          'ILLEGAL_TRANSITION',
          409,
          'لا يمكن تسجيل دفعة إلا على فاتورة صادرة وغير مسددة.',
        );
      }

      const totalMinor = moneyToMinorUnits(existing.total);
      const paidMinor = moneyToMinorUnits(await this.paidTotal(tx, scope.tenantId, invoiceId));
      const amountMinor = moneyToMinorUnits(input.amount);

      assertPaymentWithinBalance(totalMinor, paidMinor, amountMinor);

      const [payment] = await tx
        .insert(payments)
        .values({
          tenantId: scope.tenantId,
          invoiceId,
          amount: input.amount,
          recordedByMemberId: scope.membershipId,
          method: input.method,
          ...(input.reference === undefined ? {} : { reference: input.reference }),
          ...(input.receivedAt === undefined ? {} : { receivedAt: new Date(input.receivedAt) }),
        })
        .returning({
          id: payments.id,
          amount: payments.amount,
          method: payments.method,
          reference: payments.reference,
          receivedAt: payments.receivedAt,
          recordedByMemberId: payments.recordedByMemberId,
          createdAt: payments.createdAt,
        });

      if (!payment) throw new Error('billing.recordPayment: insert returned no payment');

      const after = invoiceStatusForPayments(totalMinor, paidMinor + amountMinor);
      await tx
        .update(invoices)
        .set({ status: after, version: existing.version + 1, updatedAt: this.clock() })
        .where(and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)));

      await recordEvent(tx, scope, existing.requestId, 'payment_recorded', {
        visibility: 'internal',
        invoiceId,
        invoiceNumber: existing.invoiceNumber,
        paymentId: payment.id,
        amount: payment.amount,
        method: payment.method,
        reference: payment.reference,
        status: after,
        currency: 'EGP',
      });

      const detail = await this.detailTx(tx, scope, invoiceId);
      const saved = detail.payments.find((row) => row.id === payment.id);
      if (!saved) throw new Error('billing.recordPayment: the receipt is missing from the detail');
      return { invoice: detail, payment: saved };
    });
  }

  /** Voids an unsettled invoice with a reason; a paid invoice is a credit note. */
  async void(
    scope: TenantScope,
    invoiceId: string,
    input: VoidInvoiceRequest,
  ): Promise<InvoiceResponse> {
    return withTenant(this.db, scope.tenantId, async (tx) => {
      const existing = await this.lockInvoice(tx, scope, invoiceId);
      this.assertVersion(existing.version, input.version);
      assertInvoiceTransition(existing.status as InvoiceDetail['status'], 'void', {
        reason: input.reason,
      });

      await tx
        .update(invoices)
        .set({
          status: 'void',
          voidedAt: this.clock(),
          voidReason: input.reason,
          version: existing.version + 1,
          updatedAt: this.clock(),
        })
        .where(and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)));

      await recordEvent(tx, scope, existing.requestId, 'invoice_voided', {
        visibility: 'internal',
        invoiceId,
        invoiceNumber: existing.invoiceNumber,
        reason: input.reason,
        total: existing.total,
        currency: existing.currency,
      });

      return { invoice: await this.detailTx(tx, scope, invoiceId) };
    });
  }

  /**
   * The issue snapshot, or a preview for a draft.
   *
   * An issued invoice whose snapshot is missing or fails its hash is a `409`, not
   * a fresh render: a fresh render is exactly the mutable document the snapshot
   * exists to prevent.
   */
  async pdf(
    scope: TenantScope,
    invoiceId: string,
  ): Promise<{ filename: string; body: Uint8Array }> {
    const row = await withTenant(this.db, scope.tenantId, async (tx) => {
      const [selected] = await tx
        .select({
          id: invoices.id,
          invoiceNumber: invoices.invoiceNumber,
          status: invoices.status,
          key: invoices.issuedPdfKey,
          hash: invoices.issuedPdfHash,
          size: invoices.issuedPdfByteSize,
        })
        .from(invoices)
        .where(and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)));

      if (!selected) throw notFound('الفاتورة غير موجودة.');
      return selected;
    });

    if (row.key !== null) {
      const body = await this.storage.get(row.key);
      const hash = body === null ? null : createHash('sha256').update(body).digest('hex');
      if (
        body === null ||
        hash !== row.hash ||
        (row.size !== null && body.byteLength !== row.size)
      ) {
        throw new AppError(
          'INVOICE_PDF_MISSING',
          409,
          'نسخة الفاتورة الصادرة غير متاحة. لا يمكن إعادة توليد مستند صادر.',
        );
      }
      return { filename: `${row.invoiceNumber}.pdf`, body };
    }

    // A draft preview: read the snapshot data, close the transaction, then
    // render. The browser must not run while a pool client is checked out.
    const preview = await withTenant(this.db, scope.tenantId, async (tx) => {
      const detail = await this.detailTx(tx, scope, invoiceId);
      const [tenant] = await tx
        .select({ name: organizations.name, timeZone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, scope.tenantId));
      return {
        detail,
        organizationName: tenant?.name ?? '',
        timeZone: tenant?.timeZone ?? 'Africa/Cairo',
      };
    });

    const document = renderInvoiceDocument({
      organizationName: preview.organizationName,
      timeZone: preview.timeZone,
      locale: DEFAULT_LOCALE,
      generatedAt: this.clock(),
      invoice: preview.detail,
    });
    const body = await this.renderer.render(document.html, {
      format: 'A4',
      landscape: false,
      footerTemplate: document.footerTemplate,
    });
    return { filename: `${row.invoiceNumber}.pdf`, body };
  }

  // --- internals -----------------------------------------------------------

  private baseQuery(tx: Transaction) {
    return tx
      .select(invoiceBaseSelection)
      .from(invoices)
      .innerJoin(
        workOrders,
        and(eq(workOrders.tenantId, invoices.tenantId), eq(workOrders.id, invoices.workOrderId)),
      )
      .innerJoin(
        maintenanceRequests,
        and(
          eq(maintenanceRequests.tenantId, workOrders.tenantId),
          eq(maintenanceRequests.id, workOrders.requestId),
        ),
      )
      .innerJoin(
        properties,
        and(
          eq(properties.tenantId, maintenanceRequests.tenantId),
          eq(properties.id, maintenanceRequests.propertyId),
        ),
      )
      .leftJoin(
        units,
        and(
          eq(units.tenantId, maintenanceRequests.tenantId),
          eq(units.id, maintenanceRequests.unitId),
        ),
      )
      .leftJoin(
        organizationMembers,
        and(
          eq(organizationMembers.tenantId, invoices.tenantId),
          eq(organizationMembers.id, invoices.createdByMemberId),
        ),
      )
      .leftJoin(users, eq(users.id, organizationMembers.userId));
  }

  private async detailTx(
    tx: Transaction,
    scope: TenantScope,
    invoiceId: string,
  ): Promise<InvoiceDetail> {
    const [row] = await this.baseQuery(tx).where(
      and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)),
    );
    if (!row) throw notFound('الفاتورة غير موجودة.');

    const rows = await tx
      .select({
        id: invoiceLines.id,
        description: invoiceLines.description,
        amount: invoiceLines.amount,
        position: invoiceLines.position,
      })
      .from(invoiceLines)
      .where(and(eq(invoiceLines.tenantId, scope.tenantId), eq(invoiceLines.invoiceId, invoiceId)))
      .orderBy(asc(invoiceLines.position), asc(invoiceLines.id));

    const paymentRows = await tx
      .select({
        id: payments.id,
        amount: payments.amount,
        method: payments.method,
        reference: payments.reference,
        receivedAt: payments.receivedAt,
        recordedByMemberId: payments.recordedByMemberId,
        recordedByName: users.name,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .leftJoin(
        organizationMembers,
        and(
          eq(organizationMembers.tenantId, payments.tenantId),
          eq(organizationMembers.id, payments.recordedByMemberId),
        ),
      )
      .leftJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(payments.tenantId, scope.tenantId), eq(payments.invoiceId, invoiceId)))
      .orderBy(desc(payments.receivedAt), desc(payments.createdAt));

    const paidMinor = paymentRows.reduce(
      (sum, payment) => sum + moneyToMinorUnits(payment.amount),
      0,
    );

    return {
      ...this.summary(row, minorUnitsToMoney(paidMinor), rows.length),
      lines: rows,
      payments: paymentRows.map((payment) => this.mapPayment(payment, payment.recordedByName)),
    };
  }

  private summary(row: InvoiceBaseRow, paidAmount: string, lineCount: number): Invoice {
    const totalMinor = moneyToMinorUnits(row.total);
    const paidMinor = moneyToMinorUnits(paidAmount);
    return {
      id: row.id,
      invoiceNumber: row.invoiceNumber,
      workOrderId: row.workOrderId,
      workOrderTitle: row.workOrderTitle,
      requestId: row.requestId,
      requestCode: row.requestCode,
      requestTitle: row.requestTitle,
      propertyName: row.propertyName,
      unitLabel: row.unitLabel,
      currency: 'EGP',
      status: row.status as Invoice['status'],
      subtotal: row.subtotal,
      tax: row.tax,
      total: row.total,
      taxRateBasisPoints: row.taxRateBasisPoints,
      paidAmount: minorUnitsToMoney(paidMinor),
      balance: minorUnitsToMoney(Math.max(0, totalMinor - paidMinor)),
      lineCount,
      issuedAt: iso(row.issuedAt),
      dueAt: iso(row.dueAt),
      voidedAt: iso(row.voidedAt),
      voidReason: row.voidReason,
      version: row.version,
      createdByMemberId: row.createdByMemberId,
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private mapPayment(
    payment: {
      id: string;
      amount: string;
      method: string;
      reference: string | null;
      receivedAt: Date;
      recordedByMemberId: string;
      createdAt: Date;
    },
    recordedByName: string | null,
  ): Payment {
    return {
      id: payment.id,
      amount: payment.amount,
      method: payment.method as Payment['method'],
      reference: payment.reference,
      receivedAt: payment.receivedAt.toISOString(),
      recordedByMemberId: payment.recordedByMemberId,
      recordedByName,
      createdAt: payment.createdAt.toISOString(),
    };
  }

  private async lockInvoice(
    tx: Transaction,
    scope: TenantScope,
    invoiceId: string,
  ): Promise<LockedInvoice> {
    const [row] = await tx
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        status: invoices.status,
        total: invoices.total,
        currency: invoices.currency,
        taxRateBasisPoints: invoices.taxRateBasisPoints,
        dueAt: invoices.dueAt,
        version: invoices.version,
        workOrderId: invoices.workOrderId,
      })
      .from(invoices)
      .where(and(eq(invoices.tenantId, scope.tenantId), eq(invoices.id, invoiceId)))
      .for('update');

    if (!row) throw notFound('الفاتورة غير موجودة.');

    const [order] = await tx
      .select({ requestId: workOrders.requestId })
      .from(workOrders)
      .where(and(eq(workOrders.tenantId, scope.tenantId), eq(workOrders.id, row.workOrderId)));

    return { ...row, requestId: order?.requestId ?? '' };
  }

  private assertVersion(current: number, expected: number): void {
    if (current !== expected) {
      throw new AppError('STALE_VERSION', 409, 'تم تعديل الفاتورة من شخص آخر. أعد تحميلها.', [
        { path: 'version', message: `current version is ${current}` },
      ]);
    }
  }

  private async prefillLines(
    tx: Transaction,
    tenantId: string,
    workOrderId: string,
    workOrderTitle: string,
  ): Promise<{ description: string; amount: string }[]> {
    const [quote] = await tx
      .select({ amount: vendorQuotes.amount, vendorName: vendors.name })
      .from(vendorQuotes)
      .innerJoin(
        vendors,
        and(eq(vendors.tenantId, vendorQuotes.tenantId), eq(vendors.id, vendorQuotes.vendorId)),
      )
      .where(
        and(
          eq(vendorQuotes.tenantId, tenantId),
          eq(vendorQuotes.workOrderId, workOrderId),
          eq(vendorQuotes.status, 'approved'),
        ),
      )
      .orderBy(desc(vendorQuotes.decidedAt))
      .limit(1);

    if (quote) {
      return [{ description: `عرض سعر المورّد — ${quote.vendorName}`, amount: quote.amount }];
    }

    const logs = await tx
      .select({ minutes: workLogs.minutes })
      .from(workLogs)
      .where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.workOrderId, workOrderId)));

    const minutes = logs.reduce((sum, log) => sum + log.minutes, 0);
    if (minutes > 0) {
      return [{ description: `أعمال منفذة — ${minutes} دقيقة`, amount: '0.00' }];
    }

    return [{ description: `أمر العمل — ${workOrderTitle}`, amount: '0.00' }];
  }

  private async insertLines(
    tx: Transaction,
    tenantId: string,
    invoiceId: string,
    lines: readonly { description: string; amount: string }[],
  ): Promise<void> {
    if (lines.length === 0) return;
    await tx.insert(invoiceLines).values(
      lines.map((line, position) => ({
        tenantId,
        invoiceId,
        description: line.description,
        amount: line.amount,
        position,
      })),
    );
  }

  private async lineAmounts(
    tx: Transaction,
    tenantId: string,
    invoiceId: string,
  ): Promise<string[]> {
    const rows = await tx
      .select({ amount: invoiceLines.amount })
      .from(invoiceLines)
      .where(and(eq(invoiceLines.tenantId, tenantId), eq(invoiceLines.invoiceId, invoiceId)))
      .orderBy(asc(invoiceLines.position));
    return rows.map((row) => row.amount);
  }

  private async paidTotal(tx: Transaction, tenantId: string, invoiceId: string): Promise<string> {
    const [row] = await tx
      .select({ paid: sql<string>`coalesce(sum(${payments.amount}), 0)::text` })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.invoiceId, invoiceId)));
    return row?.paid ?? '0.00';
  }

  private async paidByInvoice(
    tx: Transaction,
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({
        invoiceId: payments.invoiceId,
        paid: sql<string>`sum(${payments.amount})::text`,
      })
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), inArray(payments.invoiceId, ids)))
      .groupBy(payments.invoiceId);
    return new Map(rows.map((row) => [row.invoiceId, row.paid]));
  }

  private async lineCountByInvoice(
    tx: Transaction,
    tenantId: string,
    ids: string[],
  ): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await tx
      .select({
        invoiceId: invoiceLines.invoiceId,
        count: sql<number>`count(*)::int`,
      })
      .from(invoiceLines)
      .where(and(eq(invoiceLines.tenantId, tenantId), inArray(invoiceLines.invoiceId, ids)))
      .groupBy(invoiceLines.invoiceId);
    return new Map(rows.map((row) => [row.invoiceId, row.count]));
  }
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
