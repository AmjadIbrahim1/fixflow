import { computeInvoiceTotals, moneyToMinorUnits } from '@fixflow/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createInvoice,
  createInvoiceLine,
  createMembership,
  createOrganization,
  createPayment,
  createProperty,
  createRequest,
  createUser,
  createWorkOrder,
  expectPgError,
} from '../../test/factories.js';
import { startTestDatabase, type TestDatabase } from '../../test/helpers/database.js';
import { findOrphanInvoiceCandidates } from '../cleanup.js';
import { nextInvoiceNumber } from '../invoice-code.js';
import { withTenant } from '../tenant.js';

import { invoiceLines, invoices } from './billing.js';

/**
 * The billing tables (P11-T1).
 *
 * The state machine is proved in `@fixflow/shared`; this suite proves what the
 * *database* refuses: a total that does not equal its parts, a currency other
 * than EGP, an invoice without a work order (edge Q90), a number reused inside
 * one tenant, a payment for another tenant's invoice, and a state whose
 * timestamps contradict it.
 */
describe('invoice schema', () => {
  let tdb: TestDatabase;

  beforeAll(async () => {
    tdb = await startTestDatabase();
  }, 180_000);

  afterAll(async () => {
    await tdb.close();
  });

  beforeEach(async () => {
    await tdb.truncateAll();
  });

  /** A tenant with one property, one resident, and one work order to bill. */
  async function seed(label = 'a') {
    const org = await createOrganization(tdb.db, { slug: `billing-${label}` });
    const user = await createUser(tdb.db, { email: `billing-${label}@example.test` });
    const member = await createMembership(tdb.db, { tenantId: org.id, userId: user.id });
    const property = await createProperty(tdb.db, { tenantId: org.id });
    const request = await createRequest(tdb.db, {
      tenantId: org.id,
      propertyId: property.id,
      requesterMemberId: member.id,
    });
    const order = await createWorkOrder(tdb.db, { tenantId: org.id, requestId: request.id });
    return { org, user, member, property, request, order };
  }

  it('defaults currency to EGP and accepts totals computed from the line sum', async () => {
    const { org, order, member } = await seed();
    const totals = computeInvoiceTotals(['100.00', '50.05'], 1400);

    const invoice = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
      subtotal: totals.subtotal,
      tax: totals.tax,
      total: totals.total,
      taxRateBasisPoints: 1400,
    });

    await createInvoiceLine(tdb.db, {
      tenantId: org.id,
      invoiceId: invoice.id,
      description: 'Labour',
      amount: '100.00',
      position: 0,
    });
    await createInvoiceLine(tdb.db, {
      tenantId: org.id,
      invoiceId: invoice.id,
      description: 'Parts',
      amount: '50.05',
      position: 1,
    });

    const lines = await tdb.db
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoice.id));

    const lineSumMinor = lines.reduce((sum, line) => sum + moneyToMinorUnits(line.amount), 0);
    expect(lineSumMinor).toBe(totals.subtotalMinor);
    expect(invoice.currency).toBe('EGP');
    expect(moneyToMinorUnits(invoice.total)).toBe(
      moneyToMinorUnits(invoice.subtotal) + moneyToMinorUnits(invoice.tax),
    );
    expect(invoice.total).toBe('171.06');
  });

  it('refuses a total that is not subtotal + tax', async () => {
    const { org, order, member } = await seed();

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        createdByMemberId: member.id,
        subtotal: '100.00',
        tax: '14.00',
        total: '114.01',
      }),
      '23514',
    );
  });

  it('keeps the state and its timestamps honest', async () => {
    const { org, order, member } = await seed();

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        createdByMemberId: member.id,
        status: 'issued',
      }),
      '23514', // issued without issued_at
    );

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        createdByMemberId: member.id,
        status: 'draft',
        issuedAt: new Date(),
      }),
      '23514', // a draft cannot already be issued
    );

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        createdByMemberId: member.id,
        status: 'void',
      }),
      '23514', // void without voided_at and a reason
    );
  });

  it("requires a work order and refuses another tenant's work order (Q90)", async () => {
    const a = await seed('a');
    const b = await seed('b');

    await expectPgError(
      tdb.pool.query(
        `insert into "invoices" ("tenant_id", "invoice_number", "work_order_id", "created_by_member_id")
         values ($1, 'INV-NO-JOB', null, $2)`,
        [a.org.id, a.member.id],
      ),
      '23502', // not_null_violation
    );

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: a.org.id,
        workOrderId: b.order.id,
        createdByMemberId: a.member.id,
      }),
      '23503', // composite FK spans (tenant_id, work_order_id)
    );
  });

  it('reuses an invoice number across tenants but not inside one tenant', async () => {
    const a = await seed('a');
    const b = await seed('b');

    await createInvoice(tdb.db, {
      tenantId: a.org.id,
      workOrderId: a.order.id,
      createdByMemberId: a.member.id,
      invoiceNumber: 'INV-2026-0001',
    });
    await createInvoice(tdb.db, {
      tenantId: b.org.id,
      workOrderId: b.order.id,
      createdByMemberId: b.member.id,
      invoiceNumber: 'INV-2026-0001',
    });

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: a.org.id,
        workOrderId: a.order.id,
        createdByMemberId: a.member.id,
        invoiceNumber: 'INV-2026-0001',
      }),
      '23505',
    );
  });

  it('refuses an invalid payment and a payment on another tenant invoice', async () => {
    const a = await seed('a');
    const b = await seed('b');

    const invoice = await createInvoice(tdb.db, {
      tenantId: a.org.id,
      workOrderId: a.order.id,
      createdByMemberId: a.member.id,
      status: 'issued',
      issuedAt: new Date(),
      subtotal: '100.00',
      tax: '14.00',
      total: '114.00',
      taxRateBasisPoints: 1400,
    });

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: a.org.id,
        invoiceId: invoice.id,
        recordedByMemberId: a.member.id,
        amount: '0.00',
      }),
      '23514',
    );

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: a.org.id,
        invoiceId: invoice.id,
        recordedByMemberId: a.member.id,
        amount: '10.00',
        method: 'crypto',
      }),
      '23514',
    );

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: b.org.id,
        invoiceId: invoice.id,
        recordedByMemberId: b.member.id,
        amount: '10.00',
      }),
      '23503',
    );

    const payment = await createPayment(tdb.db, {
      tenantId: a.org.id,
      invoiceId: invoice.id,
      recordedByMemberId: a.member.id,
      amount: '10.00',
      method: 'bank_transfer',
      reference: 'TRX-1',
    });
    expect(payment.amount).toBe('10.00');
  });

  it('stops the sum of payments at the total and refuses payment on a draft', async () => {
    const a = await seed('a');
    const b = await seed('b');

    const draft = await createInvoice(tdb.db, {
      tenantId: a.org.id,
      workOrderId: a.order.id,
      createdByMemberId: a.member.id,
      subtotal: '100.00',
      tax: '14.00',
      total: '114.00',
      taxRateBasisPoints: 1400,
    });

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: a.org.id,
        invoiceId: draft.id,
        amount: '10.00',
        recordedByMemberId: a.member.id,
      }),
      '23514', // a draft has not been issued
    );

    const invoice = await createInvoice(tdb.db, {
      tenantId: b.org.id,
      workOrderId: b.order.id,
      createdByMemberId: b.member.id,
      status: 'issued',
      issuedAt: new Date(),
      subtotal: '100.00',
      tax: '14.00',
      total: '114.00',
      taxRateBasisPoints: 1400,
    });

    await createPayment(tdb.db, {
      tenantId: b.org.id,
      invoiceId: invoice.id,
      amount: '100.00',
      recordedByMemberId: b.member.id,
    });
    await createPayment(tdb.db, {
      tenantId: b.org.id,
      invoiceId: invoice.id,
      amount: '14.00',
      recordedByMemberId: b.member.id,
    });

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: b.org.id,
        invoiceId: invoice.id,
        amount: '0.01',
        recordedByMemberId: b.member.id,
      }),
      '23514', // 114.01 would exceed the 114.00 total
    );
  });

  it('requires a recorder in the same tenant and refuses deleting a payment', async () => {
    const a = await seed('a');
    const b = await seed('b');

    const invoice = await createInvoice(tdb.db, {
      tenantId: a.org.id,
      workOrderId: a.order.id,
      createdByMemberId: a.member.id,
      status: 'issued',
      issuedAt: new Date(),
      subtotal: '100.00',
      tax: '14.00',
      total: '114.00',
      taxRateBasisPoints: 1400,
    });

    await expectPgError(
      tdb.pool.query(
        `insert into "payments" ("tenant_id", "invoice_id", "amount", "method")
         values ($1, $2, '10.00', 'cash')`,
        [a.org.id, invoice.id],
      ),
      '23502', // recorded_by_member_id is part of the audit
    );

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: a.org.id,
        invoiceId: invoice.id,
        amount: '10.00',
        recordedByMemberId: b.member.id,
      }),
      '23503', // the recorder must belong to the invoice's tenant
    );

    const payment = await createPayment(tdb.db, {
      tenantId: a.org.id,
      invoiceId: invoice.id,
      amount: '10.00',
      recordedByMemberId: a.member.id,
    });
    await expectPgError(
      tdb.pool.query(`delete from "payments" where "id" = $1`, [payment.id]),
      '23514', // a recorded receipt is evidence, not an editable row
    );
  });

  it('freezes the financial fields and the lines once issued', async () => {
    const { org, order, member } = await seed();

    const invoice = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
      status: 'issued',
      issuedAt: new Date(),
      subtotal: '100.00',
      tax: '14.00',
      total: '114.00',
      taxRateBasisPoints: 1400,
    });

    await expectPgError(
      tdb.pool.query(
        `update "invoices"
            set "subtotal" = '90.00', "tax" = '12.60', "total" = '102.60'
          where "id" = $1`,
        [invoice.id],
      ),
      '23514', // issued money is immutable; void and replace instead
    );

    await expectPgError(
      createInvoiceLine(tdb.db, {
        tenantId: org.id,
        invoiceId: invoice.id,
        description: 'Late addition',
        amount: '1.00',
      }),
      '23514', // lines belong to the draft, not to the issued document
    );
  });

  it('requires the issue snapshot whenever a row leaves draft', async () => {
    const { org, order, member } = await seed();

    await expectPgError(
      tdb.pool.query(
        `insert into "invoices"
           ("tenant_id", "invoice_number", "work_order_id", "created_by_member_id",
            "status", "issued_at", "subtotal", "tax", "total")
         values ($1, 'INV-NO-PDF', $2, $3, 'issued', now(), '0.00', '0.00', '0.00')`,
        [org.id, order.id, member.id],
      ),
      '23514', // an issued invoice without its stored PDF
    );

    const invoice = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
      status: 'issued',
      issuedAt: new Date(),
    });

    await expectPgError(
      tdb.pool.query(`update "invoices" set "issued_pdf_hash" = 'deadbeef' where "id" = $1`, [
        invoice.id,
      ]),
      '23514', // the hash is a full SHA-256, not any string
    );
  });

  it('bills one live invoice per work order and frees the job after a void', async () => {
    const { org, order, member } = await seed();

    const first = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
    });

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        createdByMemberId: member.id,
      }),
      '23505', // two live bills for one job
    );

    await tdb.pool.query(
      `update "invoices"
          set "status" = 'void', "voided_at" = now(), "void_reason" = 'wrong price'
        where "id" = $1`,
      [first.id],
    );

    const replacement = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
    });
    expect(replacement.status).toBe('draft');
  });

  it('allocates invoice numbers per tenant and never reuses one', async () => {
    const a = await seed('a');
    const b = await seed('b');

    const first = await withTenant(tdb.db, a.org.id, (tx) => nextInvoiceNumber(tx, a.org.id));
    const second = await withTenant(tdb.db, a.org.id, (tx) => nextInvoiceNumber(tx, a.org.id));
    const other = await withTenant(tdb.db, b.org.id, (tx) => nextInvoiceNumber(tx, b.org.id));

    expect(first).toBe('INV-000001');
    expect(second).toBe('INV-000002');
    expect(other).toBe('INV-000001');
  });

  it('lets a tenant deletion cascade through its receipts and lines', async () => {
    const f = await seed();
    const invoice = await createInvoice(tdb.db, {
      tenantId: f.org.id,
      workOrderId: f.order.id,
      createdByMemberId: f.member.id,
      subtotal: '100.00',
      tax: '14.00',
      total: '114.00',
      taxRateBasisPoints: 1400,
    });
    const line = await createInvoiceLine(tdb.db, {
      tenantId: f.org.id,
      invoiceId: invoice.id,
      description: 'Repair',
      amount: '100.00',
    });
    await tdb.pool.query(
      `update "invoices"
          set "status" = 'issued', "issued_at" = now(),
              "issued_pdf_key" = 'invoices/test/cascade.pdf',
              "issued_pdf_hash" = repeat('a', 64),
              "issued_pdf_byte_size" = 1,
              "issued_pdf_created_at" = now()
        where "id" = $1`,
      [invoice.id],
    );
    await createPayment(tdb.db, {
      tenantId: f.org.id,
      invoiceId: invoice.id,
      amount: '10.00',
      recordedByMemberId: f.member.id,
    });

    await expectPgError(
      tdb.pool.query(`delete from "invoice_lines" where "id" = $1`, [line.id]),
      '23514', // a direct delete cannot destroy issued evidence
    );
    await expectPgError(
      tdb.pool.query(`delete from "invoices" where "id" = $1`, [invoice.id]),
      '23514', // an invoice leaves only with its tenant
    );

    await expect(
      tdb.pool.query(`delete from "organizations" where "id" = $1`, [f.org.id]),
    ).resolves.toBeDefined();
  });

  it('rounds a numeric amount to two places at the column', async () => {
    const { org, order, member } = await seed();

    const invoice = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
    });

    const line = await createInvoiceLine(tdb.db, {
      tenantId: org.id,
      invoiceId: invoice.id,
      description: 'Rounding probe',
      amount: '10.555',
    });

    expect(line.amount).toBe('10.56');
    expect(await tdb.db.select().from(invoices).where(eq(invoices.id, invoice.id))).toHaveLength(1);
  });

  it('lists only draft invoices with no snapshot as orphan-PDF candidates', async () => {
    const { org, order, member } = await seed();
    const secondOrder = await createWorkOrder(tdb.db, {
      tenantId: org.id,
      requestId: order.requestId,
    });
    const draft = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      createdByMemberId: member.id,
    });
    const issued = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: secondOrder.id,
      createdByMemberId: member.id,
      status: 'issued',
      issuedAt: new Date(),
    });

    const candidates = await withTenant(tdb.db, org.id, (tx) =>
      findOrphanInvoiceCandidates(tx, org.id),
    );

    expect(candidates.map((row) => row.id)).toEqual([draft.id]);
    expect(candidates.map((row) => row.id)).not.toContain(issued.id);
  });
});
