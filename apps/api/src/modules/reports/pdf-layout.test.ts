import { describe, expect, it } from 'vitest';

import { renderReportDocument, type RequestReportRow } from './pdf-layout.js';

/**
 * The printed report's markup (P9-T4).
 *
 * These assertions are the ones a browser would prove and a PDF cannot: a PDF is
 * an opaque binary whose text comes back as positioned glyphs, so "is this
 * document right-to-left, and is the resident's title text rather than markup"
 * has to be answered on the HTML that produces it. The browser test
 * (`export-pdf.integration.test.ts`) then proves the HTML becomes a real PDF.
 *
 * The Arabic sample is deliberately the kind of text the product stores: a
 * property name, a unit label with Arabic-Indic digits, and a title that a person
 * typed rather than a value the code chose.
 */
const REQUEST_ROW: RequestReportRow = {
  id: '0193b0aa-0000-7000-8000-000000000001',
  code: 'REQ-000123',
  title: 'تسريب مياه في الحمام',
  description: 'المياه تنزل من تحت الحوض منذ يومين.',
  status: 'in_progress',
  priority: 'high',
  categoryNameAr: 'سباكة',
  categoryNameEn: 'Plumbing',
  propertyName: 'برج النخيل',
  unitLabel: 'شقة ١٢',
  requesterName: 'منى عبد الرحمن',
  createdAt: new Date('2026-11-30T09:15:00Z'),
  updatedAt: new Date('2026-12-01T08:00:00Z'),
  closedAt: null,
};

function arabicDocument(rows: RequestReportRow[] = [REQUEST_ROW]) {
  return renderReportDocument({
    resource: 'requests',
    locale: 'ar',
    organizationName: 'النخيل لإدارة العقارات',
    timeZone: 'Africa/Cairo',
    generatedAt: new Date('2026-12-01T10:00:00Z'),
    rows,
    filters: {},
  });
}

describe('pdf report layout', () => {
  it('lays an Arabic report out right-to-left', () => {
    const { html } = arabicDocument();

    expect(html).toContain('dir="rtl"');
    expect(html).toContain('lang="ar"');
  });

  it('lays an English report out left-to-right', () => {
    const { html } = renderReportDocument({
      resource: 'requests',
      locale: 'en',
      organizationName: 'Nile Property Management',
      timeZone: 'Africa/Cairo',
      generatedAt: new Date('2026-12-01T10:00:00Z'),
      rows: [REQUEST_ROW],
      filters: {},
    });

    expect(html).toContain('dir="ltr"');
    expect(html).toContain('lang="en"');
    // Both locales name the same row: the columns are the report, not the language.
    expect(html).toContain('REQ-000123');
  });

  it('prints a resident’s text as text, never as markup', () => {
    const { html } = arabicDocument([
      {
        ...REQUEST_ROW,
        title: '<script>alert("xss")</script>',
        description: 'a < b & c > d',
      },
    ]);

    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('a &lt; b &amp; c &gt; d');
  });

  it('carries the code, the location, the requester and a readable status', () => {
    const { html } = arabicDocument();

    expect(html).toContain('REQ-000123');
    expect(html).toContain('برج النخيل');
    expect(html).toContain('شقة ١٢');
    expect(html).toContain('منى عبد الرحمن');
    // A printed report is read by a person: `in_progress` is a value a database
    // stores, and the sheet says what it means.
    expect(html).toContain('قيد التنفيذ');
    expect(html).not.toContain('in_progress');
  });

  it('names the filters that produced the report', () => {
    const { html } = arabicDocument();

    // The line is provenance: a sheet on a desk must say what it covers, and
    // "nothing was filtered" is an answer a reader needs rather than an empty
    // label followed by a colon.
    expect(html).toContain('الفلاتر');
    expect(html).toContain('كل الطلبات');

    const filtered = renderReportDocument({
      resource: 'requests',
      locale: 'ar',
      organizationName: 'النخيل لإدارة العقارات',
      timeZone: 'Africa/Cairo',
      generatedAt: new Date('2026-12-01T10:00:00Z'),
      rows: [REQUEST_ROW],
      filters: { status: 'pending', q: 'تسريب' },
    });

    expect(filtered.html).toContain('تسريب');
    expect(filtered.html).toContain('بانتظار المراجعة');
    expect(filtered.html).not.toContain('كل الطلبات');
  });

  it('says so when the filters matched nothing', () => {
    const { html, footerTemplate } = arabicDocument([]);

    expect(html).toContain('لا توجد صفوف');
    // No table body to print, but the document is still a document.
    expect(html).toContain('تقرير طلبات الصيانة');
    expect(footerTemplate).toContain('class="pageNumber"');
  });

  it('fits every column inside the page width', () => {
    const { html, page } = arabicDocument();

    // Ten columns on portrait A4 overflow or squeeze; the report is printed across
    // the sheet, and the table is fixed so a long word cannot widen it.
    expect(page.landscape).toBe(true);
    expect(html).toContain('table-layout: fixed');

    const widths = [...html.matchAll(/<col style="width:(\d+)%">/g)].map((match) =>
      Number(match[1]),
    );
    expect(widths).toHaveLength(10);
    expect(widths.reduce((total, width) => total + width, 0)).toBe(100);
    // Overflow is what fixed layout prevents, so `overflow-wrap` is the safety net
    // for a single word longer than its column.
    expect(html).toContain('overflow-wrap: anywhere');
  });

  it('prints a work-order report with its assignees', () => {
    const { html } = renderReportDocument({
      resource: 'work-orders',
      locale: 'ar',
      organizationName: 'النخيل لإدارة العقارات',
      timeZone: 'Africa/Cairo',
      generatedAt: new Date('2026-12-01T10:00:00Z'),
      rows: [
        {
          id: '0193b0aa-0000-7000-8000-000000000002',
          requestCode: 'REQ-000123',
          requestTitle: 'تسريب مياه في الحمام',
          title: 'استبدال خلاط الحوض',
          status: 'in_progress',
          assignees: 'خالد فتحي · سامح نبيل',
          scheduledAt: new Date('2026-11-30T10:00:00Z'),
          startedAt: new Date('2026-11-30T11:30:00Z'),
          completedAt: null,
          createdAt: new Date('2026-11-30T09:30:00Z'),
        },
      ],
      filters: {},
    });

    expect(html).toContain('تقرير أوامر العمل');
    expect(html).toContain('استبدال خلاط الحوض');
    expect(html).toContain('خالد فتحي · سامح نبيل');
    expect(html).toContain('REQ-000123');
  });
});
