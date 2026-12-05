import { AppError } from './errors.js';

/**
 * The invoice lifecycle and its money arithmetic (P11-T1).
 *
 * The product bills in EGP and stores every amount as `numeric(12,2)`. Two rules
 * follow from that and live here so the API, the worker, and the screens cannot
 * each answer them differently:
 *
 *  - **A status moves only along the table below.** `paid` is settled, `void` is
 *    final, and an invoice cannot be voided once the money is in. The one refusal
 *    that matters most is `paid → void`: reversing a settled debt is a credit
 *    note, not an edit.
 *  - **Money is integer minor units, never a JavaScript float.** `0.1 + 0.2` is
 *    not a currency. The parsers take the decimal string the database and the
 *    wire already use, and the totals are summed and taxed as integers.
 *
 * Tax is rounded **once per invoice, after the line sum** (half up, in piasters).
 * Rounding per line and then summing would make the tax depend on how a bill was
 * split into rows, and a bill that changes its total when two lines are merged is
 * a bug an accountant will find. `taxRateBasisPoints` uses basis points — 1400 is
 * 14.00% — because the rate is stored as an integer and never becomes a float.
 */

/** Every status an invoice can be in, in lifecycle order. */
export const INVOICE_STATUSES = ['draft', 'issued', 'partially_paid', 'paid', 'void'] as const;

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** How money actually arrived. A gateway is out of scope (D4). */
export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'cheque'] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Where an invoice may go next.
 *
 * `void` is available from every unsettled state (a draft can be discarded, an
 * issued invoice can be withdrawn) but never from `paid`. Both `paid` and `void`
 * are terminal.
 *
 * `issued → partially_paid | paid` is the payment edge. Recording a second
 * partial payment keeps the status at `partially_paid`; that is not a transition,
 * so it is not in the table.
 */
export const INVOICE_TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  draft: ['issued', 'void'],
  issued: ['partially_paid', 'paid', 'void'],
  partially_paid: ['paid', 'void'],
  paid: [],
  void: [],
};

/** Whether this edge exists. */
export function canTransitionInvoice(from: InvoiceStatus, to: InvoiceStatus): boolean {
  return INVOICE_TRANSITIONS[from].includes(to);
}

export interface InvoiceTransitionOptions {
  /** Required by `void`; recorded on the invoice and its timeline. */
  reason?: string;
}

/**
 * Throws unless the invoice may move from `from` to `to`.
 *
 * A `void` also needs a reason. The API validates the body first, but this is the
 * single authority: a caller that reaches the service without a reason is refused
 * the same way whether the request arrived over HTTP or from a job.
 */
export function assertInvoiceTransition(
  from: InvoiceStatus,
  to: InvoiceStatus,
  options: InvoiceTransitionOptions = {},
): void {
  if (!canTransitionInvoice(from, to)) {
    throw new AppError('ILLEGAL_TRANSITION', 409, `لا يمكن الانتقال من «${from}» إلى «${to}».`, [
      { path: 'status', message: `transition ${from} → ${to} does not exist` },
    ]);
  }

  if (to === 'void' && (options.reason ?? '').trim() === '') {
    throw new AppError('ILLEGAL_TRANSITION', 409, 'إلغاء الفاتورة يتطلب ذكر السبب.', [
      { path: 'reason', message: 'voiding an invoice requires a reason' },
    ]);
  }
}

/**
 * The largest amount `numeric(12,2)` can hold, in piasters.
 *
 * `numeric(12,2)` is ten integer digits and two decimals: 9,999,999,999.99.
 * Parsing is where an impossible amount is refused, because the database would
 * otherwise answer with a range error naming a column instead of the field.
 */
export const MAX_INVOICE_MINOR_UNITS = 999_999_999_999;

const MONEY_AMOUNT_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

function assertValidMinorUnits(minor: number): void {
  if (!Number.isSafeInteger(minor) || minor < 0 || minor > MAX_INVOICE_MINOR_UNITS) {
    throw new RangeError(
      `amount must be a non-negative whole number of minor units no greater than ${MAX_INVOICE_MINOR_UNITS}`,
    );
  }
}

/** Parses a two-place decimal string (`"123.45"`) into piasters (`12345`). */
export function moneyToMinorUnits(value: string): number {
  if (!MONEY_AMOUNT_PATTERN.test(value)) {
    throw new RangeError('amount must be a decimal string with at most two places');
  }

  const [whole = '0', fraction = ''] = value.split('.');
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  assertValidMinorUnits(minor);
  return minor;
}

/** Formats piasters back to the two-place decimal string the wire uses. */
export function minorUnitsToMoney(minor: number): string {
  assertValidMinorUnits(minor);
  const whole = Math.floor(minor / 100);
  const cents = minor % 100;
  return `${whole}.${String(cents).padStart(2, '0')}`;
}

export interface InvoiceTotals {
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  subtotal: string;
  tax: string;
  total: string;
}

/**
 * Sums the lines, applies the invoice's tax rate in basis points, and returns the
 * three amounts the `invoices` row stores.
 *
 * Half-up rounding is implemented with `BigInt` so the result does not depend on
 * binary floating point. `taxRateBasisPoints` must be an integer in `0…10000`
 * (0–100%); a rate outside that range is a caller bug, not a tax.
 */
export function computeInvoiceTotals(
  lineAmounts: readonly string[],
  taxRateBasisPoints = 0,
): InvoiceTotals {
  if (
    !Number.isInteger(taxRateBasisPoints) ||
    taxRateBasisPoints < 0 ||
    taxRateBasisPoints > 10_000
  ) {
    throw new RangeError('taxRateBasisPoints must be an integer between 0 and 10000');
  }

  let subtotalMinor = 0;
  for (const amount of lineAmounts) {
    subtotalMinor += moneyToMinorUnits(amount);
    assertValidMinorUnits(subtotalMinor);
  }

  const numerator = BigInt(subtotalMinor) * BigInt(taxRateBasisPoints);
  const taxMinor = Number((numerator + 5000n) / 10_000n);
  assertValidMinorUnits(taxMinor);

  const totalMinor = subtotalMinor + taxMinor;
  assertValidMinorUnits(totalMinor);

  return {
    subtotalMinor,
    taxMinor,
    totalMinor,
    subtotal: minorUnitsToMoney(subtotalMinor),
    tax: minorUnitsToMoney(taxMinor),
    total: minorUnitsToMoney(totalMinor),
  };
}

/**
 * The status an issued invoice should carry after its recorded payments.
 *
 * Returns `issued` when nothing has been received, `partially_paid` while the
 * balance is positive, and `paid` once it is covered. An overpayment still reads
 * `paid` — refusing the excess is the API's rule, but a status function must not
 * claim an over-paid invoice is somehow not paid.
 */
export function invoiceStatusForPayments(
  totalMinor: number,
  paidMinor: number,
): 'issued' | 'partially_paid' | 'paid' {
  assertValidMinorUnits(totalMinor);
  assertValidMinorUnits(paidMinor);

  if (paidMinor <= 0) return 'issued';
  if (paidMinor >= totalMinor) return 'paid';
  return 'partially_paid';
}

/** What is still owed, never negative. */
export function invoiceBalanceMinor(totalMinor: number, paidMinor: number): number {
  assertValidMinorUnits(totalMinor);
  assertValidMinorUnits(paidMinor);
  return Math.max(0, totalMinor - paidMinor);
}

/**
 * Refuses a payment that would take the invoice past its total.
 *
 * This is the domain half of the overpayment rule; the database has the same rule
 * as a trigger (P11-T2), because two writers can read the same balance before
 * either inserts. The API checks here to answer `400 PAYMENT_EXCEEDS_BALANCE`
 * with the remaining balance, and the trigger is what makes it true.
 *
 * An amount of zero is a malformed payment rather than a zero-value one: the
 * `payments` table has no meaningful row for it, and a caller that sends it has
 * confused "record a payment" with "do nothing".
 */
export function assertPaymentWithinBalance(
  totalMinor: number,
  paidMinor: number,
  amountMinor: number,
): void {
  assertValidMinorUnits(totalMinor);
  assertValidMinorUnits(paidMinor);
  assertValidMinorUnits(amountMinor);

  if (amountMinor === 0) {
    throw new RangeError('payment amount must be greater than zero');
  }

  const balance = invoiceBalanceMinor(totalMinor, paidMinor);
  if (amountMinor > balance) {
    throw new AppError(
      'PAYMENT_EXCEEDS_BALANCE',
      400,
      `الدفعة تتجاوز المتبقي (${minorUnitsToMoney(balance)}).`,
      [
        {
          path: 'amount',
          message: `payment of ${minorUnitsToMoney(amountMinor)} exceeds the outstanding ${minorUnitsToMoney(balance)}`,
        },
      ],
    );
  }
}

/**
 * The private object key of an invoice's issue snapshot (P11-T2/P12-T2).
 *
 * Deterministic and tenant-scoped on purpose: a retry after a failure overwrites
 * the same object rather than leaving a second orphan, and the worker's
 * reconciliation can compute the key for a draft without the invoice row
 * carrying it (the row that would name it is the one not committed yet).
 */
export function invoicePdfObjectKey(tenantId: string, invoiceId: string): string {
  return `invoices/${tenantId}/${invoiceId}.pdf`;
}
