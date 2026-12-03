import { describe, expect, it } from 'vitest';

import { AppError } from './errors.js';
import {
  INVOICE_STATUSES,
  INVOICE_TRANSITIONS,
  assertInvoiceTransition,
  assertPaymentWithinBalance,
  canTransitionInvoice,
  computeInvoiceTotals,
  invoiceBalanceMinor,
  invoiceStatusForPayments,
  minorUnitsToMoney,
  moneyToMinorUnits,
} from './invoice-status.js';

/**
 * The invoice lifecycle and its money arithmetic (P11-T1).
 *
 * Four rules are pinned here because every later billing screen depends on them:
 *
 *  - a paid invoice cannot be voided, or a settled debt becomes editable history;
 *  - money never becomes a JavaScript float, so a third decimal and a negative
 *    amount are refused at the parser rather than rounded on the way to Postgres;
 *  - tax is rounded **in minor units**, once, after the line sum; and
 *  - the status after a payment is derived from the outstanding balance, not
 *    guessed by the caller.
 */
describe('invoice status', () => {
  it('offers exactly the documented edges', () => {
    expect(INVOICE_TRANSITIONS).toEqual({
      draft: ['issued', 'void'],
      issued: ['partially_paid', 'paid', 'void'],
      partially_paid: ['paid', 'void'],
      paid: [],
      void: [],
    });
  });

  it('refuses to void a paid invoice and every move out of a settled state', () => {
    expect(canTransitionInvoice('paid', 'void')).toBe(false);
    expect(canTransitionInvoice('paid', 'partially_paid')).toBe(false);
    expect(canTransitionInvoice('void', 'issued')).toBe(false);

    let thrown: unknown;
    try {
      assertInvoiceTransition('paid', 'void', { reason: 'customer disputed the charge' });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('ILLEGAL_TRANSITION');
    expect((thrown as AppError).status).toBe(409);
  });

  it('requires a reason for a void and allows it from an unsettled invoice', () => {
    expect(() => assertInvoiceTransition('issued', 'void')).toThrow(AppError);
    expect(() => assertInvoiceTransition('issued', 'void', { reason: '   ' })).toThrow(AppError);
    expect(() =>
      assertInvoiceTransition('issued', 'void', { reason: 'raised twice' }),
    ).not.toThrow();
    expect(() => assertInvoiceTransition('draft', 'issued')).not.toThrow();
  });

  it('keeps money in integer minor units and refuses malformed decimals', () => {
    expect(moneyToMinorUnits('123.45')).toBe(12_345);
    expect(moneyToMinorUnits('0.07')).toBe(7);
    expect(moneyToMinorUnits('7')).toBe(700);
    expect(minorUnitsToMoney(12_345)).toBe('123.45');
    expect(minorUnitsToMoney(7)).toBe('0.07');

    for (const invalid of ['1.234', '10.', '-1.00', '', '1,000.00', '10000000000.00']) {
      expect(() => moneyToMinorUnits(invalid), invalid).toThrow(RangeError);
    }
  });

  it('sums lines and rounds the tax once in minor units', () => {
    // 100.00 + 50.05 = 150.05; 14% is 21.007 → 21.01, not 21.006999…
    expect(computeInvoiceTotals(['100.00', '50.05'], 1400)).toEqual({
      subtotalMinor: 15_005,
      taxMinor: 2_101,
      totalMinor: 17_106,
      subtotal: '150.05',
      tax: '21.01',
      total: '171.06',
    });

    // A half-cent is rounded up: 0.05 × 14% = 0.007 → 0.01.
    expect(computeInvoiceTotals(['0.05'], 1400).taxMinor).toBe(1);
    expect(computeInvoiceTotals([], 1400)).toEqual({
      subtotalMinor: 0,
      taxMinor: 0,
      totalMinor: 0,
      subtotal: '0.00',
      tax: '0.00',
      total: '0.00',
    });
    expect(() => computeInvoiceTotals(['1.00'], -1)).toThrow(RangeError);
    expect(() => computeInvoiceTotals(['1.00'], 10_001)).toThrow(RangeError);
  });

  it('derives partially_paid and paid from the outstanding balance', () => {
    expect(invoiceStatusForPayments(10_000, 0)).toBe('issued');
    expect(invoiceStatusForPayments(10_000, 4_000)).toBe('partially_paid');
    expect(invoiceStatusForPayments(10_000, 10_000)).toBe('paid');
    expect(invoiceStatusForPayments(10_000, 12_000)).toBe('paid');
    expect(invoiceBalanceMinor(10_000, 4_000)).toBe(6_000);
    expect(invoiceBalanceMinor(10_000, 12_000)).toBe(0);
    expect(INVOICE_STATUSES).toContain(invoiceStatusForPayments(1, 1));
  });

  it('refuses a payment past the outstanding balance', () => {
    expect(() => assertPaymentWithinBalance(10_000, 4_000, 6_000)).not.toThrow();
    expect(() => assertPaymentWithinBalance(10_000, 4_000, 1)).not.toThrow();

    let thrown: unknown;
    try {
      assertPaymentWithinBalance(10_000, 4_000, 6_001);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('PAYMENT_EXCEEDS_BALANCE');
    expect((thrown as AppError).status).toBe(400);

    expect(() => assertPaymentWithinBalance(10_000, 0, 0)).toThrow(RangeError);
  });
});
