import { directionOf, type Locale } from '@fixflow/shared';

import type {
  ExportFilters,
  ExportResource,
  RequestExportRow,
  WorkOrderExportRow,
} from '@fixflow/db';

/**
 * The printed report's markup (P9-T4).
 *
 * A PDF is Chromium's rendering of HTML, so this module is where the report
 * actually lives: the driver below it (`lib/pdf-browser.ts`) only turns a string
 * into bytes. Keeping the two apart is what lets the layout be tested without a
 * browser — direction, escaping and wording are assertions about a string, and a
 * test that has to launch Chromium to prove `dir="rtl"` is a test nobody runs.
 *
 * ## Two layouts, one document
 *
 * Requests and work orders print different columns because they answer different
 * questions: a request sheet is read by whoever triages the queue, a work-order
 * sheet by the technician holding it. They share the header, the filter line, the
 * styles and the footer, so the two cannot drift into looking like two products.
 *
 * ## Readability is a requirement, not a style
 *
 * Cells carry label text, not stored values: `in_progress` is what the database
 * holds and `قيد التنفيذ` is what the person reading the sheet needs. Statuses and
 * priorities are translated here rather than in the web app's i18n bundle because
 * this document is rendered by the server, exactly like a notification email, and
 * a server that has to fetch a translation bundle to print a status is a server
 * with a network dependency on its own frontend.
 *
 * ## Escaping
 *
 * Every user-supplied value goes through `escapeHtml`. The report is HTML, and the
 * title, description, property name and person name are all text a human typed —
 * a resident writing `<b>` in a complaint must not be able to change the layout of
 * the sheet an administrator prints, let alone inject a script into the renderer.
 */

/** The row shapes the export queries already produce; the report reads the same ones. */
export type RequestReportRow = RequestExportRow;
export type WorkOrderReportRow = WorkOrderExportRow;

/** A report is one resource rendered for one reader. */
export interface ReportDocumentInput<TRow> {
  resource: ExportResource;
  /** Chosen by the caller (`?lang=`), Arabic first per Q40. */
  locale: Locale;
  organizationName: string;
  /** IANA zone for the printed timestamps (R8: storage is UTC, display is local). */
  timeZone: string;
  generatedAt: Date;
  rows: TRow[];
  /** What narrowed the report; printed so a sheet on a desk is self-describing. */
  filters: ExportFilters;
}

/** The document plus the footer Chromium stamps on every page. */
export interface RenderedReport {
  html: string;
  footerTemplate: string;
  /**
   * The page geometry, decided here because the layout knows how many columns it
   * has.
   *
   * Ten columns on portrait A4 is a table that either overflows the sheet or
   * squeezes every Arabic word into three letters. Landscape is what a wide
   * operational report is printed in, and declaring it beside the columns keeps the
   * geometry from being a setting somebody forgets to change when a column is added.
   */
  page: { format: 'A4'; landscape: boolean };
}

/**
 * Column widths as percentages, per resource.
 *
 * Consumed with `table-layout: fixed`, which makes each column exactly this wide and
 * wraps its text: a fixed table cannot overflow the page, and an auto-laid-out one
 * can. The widest share goes to the description, because that is where a reader's
 * text lives and where a squeezed column costs the most.
 */
const COLUMN_WIDTHS: Record<ExportResource, string[]> = {
  requests: ['9%', '15%', '23%', '9%', '7%', '9%', '9%', '7%', '7%', '5%'],
  'work-orders': ['11%', '20%', '20%', '10%', '16%', '8%', '7%', '8%'],
};

/**
 * The report's wording.
 *
 * One object per locale rather than per template, for the reason the email
 * catalogue gives: a translator reviewing one screen of words keeps them
 * consistent, and a missing key is a type error instead of a blank cell.
 */
interface ReportCopy {
  documentTitle: string;
  title: string;
  organization: string;
  generatedAt: string;
  rowCount: string;
  filters: string;
  allFilters: string;
  scopedFilters: string;
  empty: string;
  footer: (page: string, total: string) => string;
  columns: { requests: string[]; workOrders: string[] };
  filtersBy: {
    status: string;
    priority: string;
    search: string;
    from: string;
    to: string;
    mine: string;
  };
  status: Record<string, string>;
  priority: Record<string, string>;
}

/**
 * Values the vocabulary in `@fixflow/shared` defines.
 *
 * Deliberately a plain record: a value the catalogue gains before this map does
 * prints as itself, which is a visible typo in a report rather than a crash on a
 * page nobody tested. The test suite pins the current vocabulary.
 */
const ARABIC_LABELS: ReportCopy = {
  documentTitle: 'تقرير FixFlow',
  title: 'تقرير طلبات الصيانة',
  organization: 'المنظمة',
  generatedAt: 'تاريخ الإصدار',
  rowCount: 'الصفوف',
  filters: 'الفلاتر',
  allFilters: 'كل الطلبات',
  scopedFilters: 'نطاق محدّد',
  empty: 'لا توجد صفوف مطابقة لهذه الفلاتر.',
  footer: (page, total) => `صفحة ${page} من ${total}`,
  columns: {
    requests: [
      'الكود',
      'العنوان',
      'الوصف',
      'الحالة',
      'الأولوية',
      'الفئة',
      'العقار',
      'الوحدة',
      'مقدّم الطلب',
      'تاريخ الإنشاء',
    ],
    workOrders: [
      'كود الطلب',
      'الطلب',
      'العمل المطلوب',
      'الحالة',
      'المسؤولون',
      'مجدول',
      'بدأ',
      'اكتمل',
    ],
  },
  filtersBy: {
    status: 'الحالة',
    priority: 'الأولوية',
    search: 'البحث',
    from: 'من تاريخ',
    to: 'إلى تاريخ',
    mine: 'طلباتي',
  },
  status: {
    pending: 'بانتظار المراجعة',
    assigned: 'مُسند',
    in_progress: 'قيد التنفيذ',
    waiting_parts: 'بانتظار قطع الغيار',
    resolved: 'تم الحل',
    closed: 'مغلق',
    rejected: 'مرفوض',
    cancelled: 'ملغي',
    completed: 'مكتمل',
  },
  priority: {
    low: 'منخفضة',
    medium: 'متوسطة',
    high: 'عالية',
    critical: 'حرجة',
  },
};

const ENGLISH_LABELS: ReportCopy = {
  documentTitle: 'FixFlow report',
  title: 'Maintenance requests report',
  organization: 'Organization',
  generatedAt: 'Generated',
  rowCount: 'Rows',
  filters: 'Filters',
  allFilters: 'all requests',
  scopedFilters: 'scoped',
  empty: 'No rows match these filters.',
  footer: (page, total) => `Page ${page} of ${total}`,
  columns: {
    requests: [
      'Code',
      'Title',
      'Description',
      'Status',
      'Priority',
      'Category',
      'Property',
      'Unit',
      'Requester',
      'Created',
    ],
    workOrders: [
      'Request code',
      'Request',
      'Work',
      'Status',
      'Assignees',
      'Scheduled',
      'Started',
      'Completed',
    ],
  },
  filtersBy: {
    status: 'Status',
    priority: 'Priority',
    search: 'Search',
    from: 'From',
    to: 'To',
    mine: 'Mine',
  },
  status: {
    pending: 'Pending review',
    assigned: 'Assigned',
    in_progress: 'In progress',
    waiting_parts: 'Waiting for parts',
    resolved: 'Resolved',
    closed: 'Closed',
    rejected: 'Rejected',
    cancelled: 'Cancelled',
    completed: 'Completed',
  },
  priority: {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    critical: 'Critical',
  },
};

const COPY: Record<Locale, ReportCopy> = { ar: ARABIC_LABELS, en: ENGLISH_LABELS };

/** The title line differs per resource, so it is not part of the shared copy. */
const WORK_ORDER_TITLES: Record<Locale, string> = {
  ar: 'تقرير أوامر العمل',
  en: 'Work orders report',
};

/** One cell's worth of text: `null`/`undefined` print as an em dash, never as "null". */
function cell(value: string | null | undefined): string {
  const text = (value ?? '').trim();
  return text === '' ? '—' : escapeHtml(text);
}

/**
 * Escapes the five characters that can change the meaning of markup.
 *
 * `&` first, or the escape of every other character would be escaped again.
 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * A timestamp as `YYYY-MM-DD HH:mm` in the organization's zone.
 *
 * Western digits in both locales (edge Q83: tables carry data digits), and the
 * zone is the organization's rather than the server's — a sheet printed in Cairo
 * must not show a deadline in the timezone of a container in Frankfurt.
 */
export function formatStamp(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(value);

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  // `24:00` is what `hour12: false` produces for midnight in some Node builds.
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}`;
}

/**
 * The filter line: what narrows this report, in words.
 *
 * Identifier filters (property, unit, category, requester) are applied but not
 * printed: a UUID in a header tells a reader nothing they can use. Their presence
 * is still disclosed, because a sheet that silently covers part of the queue is
 * worse than one that says it does.
 */
function filterSummary(filters: ExportFilters, copy: ReportCopy, locale: Locale): string {
  const parts: string[] = [];
  const statusKey = filters.status === undefined ? undefined : filters.status;
  const statusLabel = statusKey === undefined ? undefined : copy.status[statusKey];

  if (statusKey !== undefined) {
    parts.push(`${copy.filtersBy.status}: ${escapeHtml(statusLabel ?? statusKey)}`);
  }
  if (filters.priority !== undefined) {
    parts.push(
      `${copy.filtersBy.priority}: ${escapeHtml(copy.priority[filters.priority] ?? filters.priority)}`,
    );
  }
  if (filters.q !== undefined && filters.q.trim() !== '') {
    parts.push(`${copy.filtersBy.search}: ${escapeHtml(filters.q.trim())}`);
  }
  if (filters.from !== undefined) {
    parts.push(`${copy.filtersBy.from}: ${escapeHtml(shortDate(filters.from, locale))}`);
  }
  if (filters.to !== undefined) {
    parts.push(`${copy.filtersBy.to}: ${escapeHtml(shortDate(filters.to, locale))}`);
  }
  if (filters.mine === true) {
    parts.push(copy.filtersBy.mine);
  }

  const scoped =
    filters.propertyId !== undefined ||
    filters.unitId !== undefined ||
    filters.categoryId !== undefined ||
    filters.requesterId !== undefined;
  if (scoped) parts.push(copy.scopedFilters);

  return parts.length === 0 ? copy.allFilters : parts.join(' · ');
}

/** A `from`/`to` filter arrives as an ISO instant; the line shows its date part. */
function shortDate(value: string, _locale: Locale): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString().slice(0, 10);
}

/** The work-order title, which is the only line that differs between resources. */
function documentTitle(resource: ExportResource, copy: ReportCopy, locale: Locale): string {
  return resource === 'work-orders' ? WORK_ORDER_TITLES[locale] : copy.title;
}

/** Everything a cell needs besides the row itself. */
interface CellContext {
  copy: ReportCopy;
  locale: Locale;
  timeZone: string;
}

/** A nullable timestamp as a printed stamp, or an em dash when there is none. */
function stampCell(value: Date | null, ctx: CellContext): string {
  return value === null ? '—' : escapeHtml(formatStamp(value, ctx.timeZone));
}

/** The cells of one request row, in `columns.requests` order. */
function requestCells(row: RequestReportRow, ctx: CellContext): string[] {
  const { copy, locale } = ctx;
  const category =
    locale === 'ar' ? (row.categoryNameAr ?? row.categoryNameEn) : row.categoryNameEn;
  return [
    cell(row.code),
    cell(row.title),
    cell(row.description),
    cell(copy.status[row.status] ?? row.status),
    cell(copy.priority[row.priority] ?? row.priority),
    cell(category),
    cell(row.propertyName),
    cell(row.unitLabel),
    cell(row.requesterName),
    stampCell(row.createdAt, ctx),
  ];
}

/** The cells of one work-order row, in `columns.workOrders` order. */
function workOrderCells(row: WorkOrderReportRow, ctx: CellContext): string[] {
  const { copy } = ctx;
  return [
    cell(row.requestCode),
    cell(row.requestTitle),
    cell(row.title),
    cell(copy.status[row.status] ?? row.status),
    cell(row.assignees),
    stampCell(row.scheduledAt, ctx),
    stampCell(row.startedAt, ctx),
    stampCell(row.completedAt, ctx),
  ];
}

/**
 * The page styles.
 *
 * Inline rather than a stylesheet because the document has to render the same way
 * in a fresh headless browser with no network and no cached assets. `table-header-group`
 * repeats the header on every printed page; `break-inside: avoid` keeps a row
 * whole, which is the difference between a report and a column of half rows.
 *
 * **No `@page` rule.** The sheet's size, orientation and margins belong to the
 * renderer (`page()` options), and a `@page { size: A4 }` here silently overrode the
 * landscape orientation the layout asked for — the page came out portrait and the
 * assertion that measured it is the only reason the disagreement was noticed. One
 * owner per decision.
 */
const STYLE = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: 'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, 'Noto Sans Arabic', system-ui, sans-serif;
    font-size: 10px;
    color: #0f172a;
  }
  header { margin-block-end: 10px; border-block-end: 2px solid #2563eb; padding-block-end: 6px; }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .meta { margin: 0; color: #475569; font-size: 9px; }
  .filters { margin: 4px 0 0; font-size: 9px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  th, td { text-align: start; padding: 3px 4px; vertical-align: top; overflow-wrap: anywhere; }
  th { background: #eff6ff; border-block-end: 1px solid #bfdbfe; font-weight: 600; }
  tr { break-inside: avoid; }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  .empty { padding: 16px 0; color: #475569; }
`;

/**
 * Renders the whole document.
 *
 * The generic is deliberately not exposed through overloads: the caller states the
 * resource, and the two cell functions read only fields their own row type has —
 * a single union-typed body is how a work-order row ends up in a request column.
 */
export function renderReportDocument<TRow>(input: ReportDocumentInput<TRow>): RenderedReport {
  const copy = COPY[input.locale];
  const direction = directionOf(input.locale);
  const title = documentTitle(input.resource, copy, input.locale);
  const ctx: CellContext = { copy, locale: input.locale, timeZone: input.timeZone };

  const header = input.resource === 'requests' ? copy.columns.requests : copy.columns.workOrders;
  const widths = COLUMN_WIDTHS[input.resource];
  const body =
    input.resource === 'requests'
      ? (input.rows as RequestReportRow[]).map((row) => requestCells(row, ctx))
      : (input.rows as WorkOrderReportRow[]).map((row) => workOrderCells(row, ctx));

  const rows =
    body.length === 0
      ? `<p class="empty">${escapeHtml(copy.empty)}</p>`
      : `<table>
    <colgroup>${widths.map((width) => `<col style="width:${width}">`).join('')}</colgroup>
    <thead><tr>${header.map((label) => `<th>${escapeHtml(label)}</th>`).join('')}</tr></thead>
    <tbody>
${body.map((cells) => `      <tr>${cells.map((value) => `<td>${value}</td>`).join('')}</tr>`).join('\n')}
    </tbody>
  </table>`;

  const meta = [
    `${escapeHtml(copy.organization)}: ${escapeHtml(input.organizationName)}`,
    `${escapeHtml(copy.generatedAt)}: ${formatStamp(input.generatedAt, input.timeZone)}`,
    `${escapeHtml(copy.rowCount)}: ${input.rows.length}`,
  ].join(' · ');

  const html = `<!doctype html>
<html lang="${input.locale}" dir="${direction}">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body dir="${direction}">
<header>
  <h1>${escapeHtml(title)}</h1>
  <p class="meta">${meta}</p>
  <p class="filters">${escapeHtml(copy.filters)}: ${filterSummary(input.filters, copy, input.locale)}</p>
</header>
${rows}
</body>
</html>`;

  return {
    html,
    footerTemplate: footerTemplate(copy, input.locale, direction),
    page: { format: 'A4', landscape: true },
  };
}

/**
 * The footer Chromium stamps on each page.
 *
 * Chromium renders this template per page with its own page counters, which is the
 * only way HTML→PDF gets page numbers: the document itself does not know where the
 * page breaks fall. The font size is set explicitly because Chromium's default
 * footer font is zero-sized, and a footer nobody can see is not a footer.
 */
function footerTemplate(copy: ReportCopy, locale: Locale, direction: string): string {
  const page = '<span class="pageNumber"></span>';
  const total = '<span class="totalPages"></span>';
  const text = copy.footer(page, total);
  return `<div lang="${locale}" dir="${direction}" style="width:100%;font-size:9px;color:#475569;padding:0 12mm;text-align:center;">${text}</div>`;
}
