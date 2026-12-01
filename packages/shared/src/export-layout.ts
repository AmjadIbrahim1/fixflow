import { csvHeader, csvRow, type CsvValue } from './csv.js';

/**
 * The shape of the two exports (P9-T3).
 *
 * One definition, used by both processes: the API streams a small export and the
 * worker writes a stored one. Two column lists would be two files with the same
 * name and different contents, which is the defect a person only notices after a
 * spreadsheet import breaks.
 *
 * The rows arrive as plain objects — the API's query and the worker's reader both
 * hand over `RequestExportRow` / `WorkOrderExportRow` — so this module never
 * imports the database package and stays usable from either side.
 */

/** The request export's columns, in file order. */
export const REQUEST_EXPORT_COLUMNS = [
  'code',
  'title',
  'description',
  'status',
  'priority',
  'category',
  'property',
  'unit',
  'requester',
  'created_at',
  'updated_at',
  'closed_at',
] as const;

/** The work-order export's columns, in file order. */
export const WORK_ORDER_EXPORT_COLUMNS = [
  'request_code',
  'request_title',
  'title',
  'status',
  'assignees',
  'scheduled_at',
  'started_at',
  'completed_at',
  'created_at',
] as const;

/** The fields this module reads. Structural so either side's row type fits. */
export interface RequestExportValues {
  code: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  categoryNameAr: string | null;
  categoryNameEn: string | null;
  propertyName: string | null;
  unitLabel: string | null;
  requesterName: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
}

export interface WorkOrderExportValues {
  requestCode: string;
  requestTitle: string;
  title: string;
  status: string;
  assignees: string | null;
  scheduledAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}

/**
 * One request row as cells, in `REQUEST_EXPORT_COLUMNS` order.
 *
 * The category is the English name where there is one and the Arabic name
 * otherwise: an export is read in a spreadsheet, and a column that mixes
 * languages row by row is worse than one that picks and stays consistent.
 * The escaping happens in `csvRow`, not here — a cell function that both chose a
 * value and escaped it would eventually be called for only half of that.
 */
export function requestExportCells(row: RequestExportValues): CsvValue[] {
  return [
    row.code,
    row.title,
    row.description,
    row.status,
    row.priority,
    row.categoryNameEn ?? row.categoryNameAr,
    row.propertyName,
    row.unitLabel,
    row.requesterName,
    row.createdAt,
    row.updatedAt,
    row.closedAt,
  ];
}

/** One work-order row as cells, in `WORK_ORDER_EXPORT_COLUMNS` order. */
export function workOrderExportCells(row: WorkOrderExportValues): CsvValue[] {
  return [
    row.requestCode,
    row.requestTitle,
    row.title,
    row.status,
    row.assignees,
    row.scheduledAt,
    row.startedAt,
    row.completedAt,
    row.createdAt,
  ];
}

/** The header line for a resource, BOM included. */
export function exportHeader(resource: 'requests' | 'work-orders'): string {
  return csvHeader(resource === 'requests' ? REQUEST_EXPORT_COLUMNS : WORK_ORDER_EXPORT_COLUMNS);
}

/** One row of a resource as a CSV line. */
export function exportLine(resource: 'requests' | 'work-orders', row: unknown): string {
  return csvRow(
    resource === 'requests'
      ? requestExportCells(row as RequestExportValues)
      : workOrderExportCells(row as WorkOrderExportValues),
  );
}
