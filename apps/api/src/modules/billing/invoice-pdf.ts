import { DEFAULT_LOCALE, type Locale } from '@fixflow/shared';

import { escapeHtml } from '../reports/pdf-layout.js';

import type { InvoiceDetail } from '@fixflow/contracts';

/**
 * The invoice as a printable document (P11-T2).
 *
 * This module is the invoice's **issue snapshot**: the service renders it once,
 * stores the bytes, and never renders it again for that invoice. A later template
 * change, a new organization logo, or a status change cannot rewrite a document a
 * customer already holds.
 *
 * Two details are decisions rather than formatting:
 *
 *  - **The total is printed as the stored decimal string plus `EGP`.** A formatter
 *    that recomputed it from float numbers would be the one place money could
 *    drift after the database had already agreed on it.
 *  - **The document says it is a snapshot.** The sentence tells a reader why the
 *    status on the paper may differ from the status in the app today.
 */
export interface InvoicePdfInput {
  organizationName: string;
  timeZone: string;
  locale: Locale;
  generatedAt: Date;
  invoice: InvoiceDetail;
}

export interface InvoicePdfDocument {
  html: string;
  footerTemplate: string;
}

const STATUS_COPY: Record<InvoiceDetail['status'], { ar: string; en: string }> = {
  draft: { ar: 'مسودة', en: 'Draft' },
  issued: { ar: 'صادرة', en: 'Issued' },
  partially_paid: { ar: 'مدفوعة جزئيًا', en: 'Partially paid' },
  paid: { ar: 'مدفوعة', en: 'Paid' },
  void: { ar: 'ملغاة', en: 'Void' },
};

export function renderInvoiceDocument(input: InvoicePdfInput): InvoicePdfDocument {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const direction = locale === 'ar' ? 'rtl' : 'ltr';
  const copy = COPY[locale];
  const status = STATUS_COPY[input.invoice.status][locale];
  const issued = formatDate(input.invoice.issuedAt, input.timeZone, locale, copy.notIssued);
  const due = formatDate(input.invoice.dueAt, input.timeZone, locale, copy.noDue);

  const lines = input.invoice.lines
    .map(
      (line, index) => `<tr>
        <td class="num">${index + 1}</td>
        <td>${escapeHtml(line.description)}</td>
        <td class="money">${escapeHtml(line.amount)}</td>
      </tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="${locale}" dir="${direction}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.invoice.invoiceNumber)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 14mm 12mm 22mm; color: #0f172a; background: #fff;
    font-family: "Segoe UI", Tahoma, Arial, sans-serif; font-size: 12px; line-height: 1.5; }
  header { display: flex; justify-content: space-between; gap: 24px;
    border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 18px; }
  .brand { font-size: 18px; font-weight: 700; }
  .kind { font-size: 12px; color: #475569; margin-top: 2px; }
  .number { text-align: ${direction === 'rtl' ? 'left' : 'right'}; }
  .number strong { display: block; font-size: 20px; letter-spacing: 0.5px; }
  .status { display: inline-block; margin-top: 4px; padding: 2px 8px;
    border: 1px solid #475569; border-radius: 999px; font-size: 11px; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 24px; margin-bottom: 18px; }
  .meta div { padding: 8px 10px; background: #f8fafc; border: 1px solid #e2e8f0; }
  .meta dt { font-size: 10px; color: #64748b; margin-bottom: 2px; }
  .meta dd { margin: 0; font-weight: 600; }
  table.lines { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  table.lines th, table.lines td { border-bottom: 1px solid #e2e8f0; padding: 8px 6px;
    text-align: ${direction === 'rtl' ? 'right' : 'left'}; }
  table.lines th { background: #f1f5f9; font-size: 11px; color: #475569; }
  table.lines .num { width: 32px; color: #64748b; }
  table.lines .money { width: 120px; text-align: ${direction === 'rtl' ? 'left' : 'right'};
    white-space: nowrap; font-variant-numeric: tabular-nums; }
  .totals { margin-${direction === 'rtl' ? 'right' : 'left'}: auto; width: 280px;
    border: 1px solid #e2e8f0; }
  .totals div { display: flex; justify-content: space-between; padding: 6px 10px; }
  .totals .grand { border-top: 2px solid #0f172a; font-size: 15px; font-weight: 700; }
  .totals .money { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .note { margin-top: 18px; padding: 10px 12px; border: 1px dashed #94a3b8;
    color: #475569; font-size: 11px; }
  .muted { color: #64748b; }
</style>
</head>
<body>
<header>
  <div>
    <div class="brand">${escapeHtml(input.organizationName)}</div>
    <div class="kind">${copy.kind}</div>
  </div>
  <div class="number">
    <strong>${escapeHtml(input.invoice.invoiceNumber)}</strong>
    <span class="status">${escapeHtml(status)}</span>
  </div>
</header>

<dl class="meta">
  <div>
    <dt>${copy.issued}</dt>
    <dd>${escapeHtml(issued)}</dd>
  </div>
  <div>
    <dt>${copy.due}</dt>
    <dd>${escapeHtml(due)}</dd>
  </div>
  <div>
    <dt>${copy.workOrder}</dt>
    <dd>${escapeHtml(input.invoice.workOrderTitle)}</dd>
  </div>
  <div>
    <dt>${copy.request}</dt>
    <dd>${escapeHtml(input.invoice.requestCode)} · ${escapeHtml(input.invoice.requestTitle)}</dd>
  </div>
  <div>
    <dt>${copy.location}</dt>
    <dd>${escapeHtml(input.invoice.propertyName)}${
      input.invoice.unitLabel === null ? '' : ` · ${escapeHtml(input.invoice.unitLabel)}`
    }</dd>
  </div>
  <div>
    <dt>${copy.currency}</dt>
    <dd>EGP · ${copy.currencyName}</dd>
  </div>
</dl>

<table class="lines">
  <thead>
    <tr><th class="num">#</th><th>${copy.description}</th><th class="money">${copy.amount}</th></tr>
  </thead>
  <tbody>${lines}</tbody>
</table>

<div class="totals">
  <div><span>${copy.subtotal}</span><span class="money">${escapeHtml(
    input.invoice.subtotal,
  )} EGP</span></div>
  <div><span>${copy.tax} (${formatTax(input.invoice.taxRateBasisPoints, locale)})</span><span class="money">${escapeHtml(
    input.invoice.tax,
  )} EGP</span></div>
  <div class="grand"><span>${copy.total}</span><span class="money">${escapeHtml(
    input.invoice.total,
  )} EGP</span></div>
</div>

<p class="note">${copy.snapshot}</p>
<p class="muted">${copy.generated}: ${escapeHtml(
    formatDate(input.generatedAt, input.timeZone, locale),
  )}</p>
</body>
</html>`;

  return {
    html,
    footerTemplate: `<div lang="${locale}" dir="${direction}" style="width:100%;font-size:9px;color:#475569;padding:0 12mm;text-align:center;">${copy.footer('<span class="pageNumber"></span>', '<span class="totalPages"></span>')}</div>`,
  };
}

const COPY = {
  ar: {
    kind: 'فاتورة',
    issued: 'تاريخ الإصدار',
    due: 'تاريخ الاستحقاق',
    workOrder: 'أمر العمل',
    request: 'الطلب',
    location: 'الموقع',
    currency: 'العملة',
    currencyName: 'جنيه مصري',
    description: 'البيان',
    amount: 'القيمة',
    subtotal: 'الإجمالي قبل الضريبة',
    tax: 'الضريبة',
    total: 'الإجمالي',
    snapshot:
      'هذه نسخة ثابتة من الفاتورة وقت إصدارها. أي تغيير لاحق في حالة الفاتورة أو بيانات المؤسسة لا يغيّر هذا المستند.',
    generated: 'أُنشئت في',
    footer: (page: string, total: string) => `صفحة ${page} من ${total}`,
    notIssued: 'لم تُصدر بعد',
    noDue: 'غير محدد',
  },
  en: {
    kind: 'Invoice',
    issued: 'Issued',
    due: 'Due',
    workOrder: 'Work order',
    request: 'Request',
    location: 'Location',
    currency: 'Currency',
    currencyName: 'Egyptian pound',
    description: 'Description',
    amount: 'Amount',
    subtotal: 'Subtotal',
    tax: 'Tax',
    total: 'Total',
    snapshot:
      'This is a fixed copy of the invoice as it was issued. Later changes to the invoice status or the organization do not change this document.',
    generated: 'Generated',
    footer: (page: string, total: string) => `Page ${page} of ${total}`,
    notIssued: 'Not issued yet',
    noDue: 'Not set',
  },
} as const;

function formatDate(
  value: string | Date | null,
  timeZone: string,
  locale: Locale,
  emptyLabel: string = COPY[locale].notIssued,
): string {
  if (value === null) return emptyLabel;
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
    dateStyle: 'medium',
    timeZone,
  }).format(new Date(value));
}

function formatTax(basisPoints: number, locale: Locale): string {
  const percent = (basisPoints / 100).toFixed(2);
  return locale === 'ar' ? `${percent}%` : `${percent}%`;
}
