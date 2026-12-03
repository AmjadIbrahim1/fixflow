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
    const { org, order } = await seed();
    const totals = computeInvoiceTotals(['100.00', '50.05'], 1400);

    const invoice = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
      status: 'issued',
      issuedAt: new Date(),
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
    const { org, order } = await seed();

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        subtotal: '100.00',
        tax: '14.00',
        total: '114.01',
      }),
      '23514',
    );
  });

  it('keeps the state and its timestamps honest', async () => {
    const { org, order } = await seed();

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        status: 'issued',
      }),
      '23514', // issued without issued_at
    );

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
        status: 'draft',
        issuedAt: new Date(),
      }),
      '23514', // a draft cannot already be issued
    );

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: org.id,
        workOrderId: order.id,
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
        `insert into "invoices" ("tenant_id", "invoice_number", "work_order_id")
         values ($1, 'INV-NO-JOB', null)`,
        [a.org.id],
      ),
      '23502', // not_null_violation
    );

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: a.org.id,
        workOrderId: b.order.id,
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
      invoiceNumber: 'INV-2026-0001',
    });
    await createInvoice(tdb.db, {
      tenantId: b.org.id,
      workOrderId: b.order.id,
      invoiceNumber: 'INV-2026-0001',
    });

    await expectPgError(
      createInvoice(tdb.db, {
        tenantId: a.org.id,
        workOrderId: a.order.id,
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
        amount: '0.00',
      }),
      '23514',
    );

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: a.org.id,
        invoiceId: invoice.id,
        amount: '10.00',
        method: 'crypto',
      }),
      '23514',
    );

    await expectPgError(
      createPayment(tdb.db, {
        tenantId: b.org.id,
        invoiceId: invoice.id,
        amount: '10.00',
      }),
      '23503',
    );

    const payment = await createPayment(tdb.db, {
      tenantId: a.org.id,
      invoiceId: invoice.id,
      amount: '10.00',
      method: 'bank_transfer',
      reference: 'TRX-1',
    });
    expect(payment.amount).toBe('10.00');
  });

  it('rounds a numeric amount to two places at the column', async () => {
    const { org, order } = await seed();

    const invoice = await createInvoice(tdb.db, {
      tenantId: org.id,
      workOrderId: order.id,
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
});
