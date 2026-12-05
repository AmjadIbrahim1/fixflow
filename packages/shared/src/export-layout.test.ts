import { describe, expect, it } from 'vitest';

import {
  REQUEST_EXPORT_COLUMNS,
  WORK_ORDER_EXPORT_COLUMNS,
  exportHeader,
  exportLine,
  requestExportCells,
  workOrderExportCells,
  type RequestExportValues,
  type WorkOrderExportValues,
} from './export-layout.js';

/**
 * The export layout (P9-T3).
 *
 * The API streams small exports and the worker writes stored ones; both read
 * this module. A column added here without the other side is a broken
 * spreadsheet, so the tests pin the header, the cell order, and the escaping at
 * the one place that owns the shape.
 */
const requestRow: RequestExportValues = {
  code: 'REQ-000001',
  title: 'ماس كهربائي',
  description: 'لوحة الكهرباء في المدخل',
  status: 'in_progress',
  priority: 'critical',
  categoryNameAr: 'كهرباء',
  categoryNameEn: 'Electrical',
  propertyName: 'برج النخيل',
  unitLabel: 'شقة 12',
  requesterName: 'Sara Ali',
  createdAt: new Date('2026-11-01T08:00:00.000Z'),
  updatedAt: new Date('2026-11-01T09:00:00.000Z'),
  closedAt: null,
};

const workOrderRow: WorkOrderExportValues = {
  requestCode: 'REQ-000001',
  requestTitle: 'ماس كهربائي',
  title: 'إصلاح لوحة',
  status: 'completed',
  assignees: 'Ali; Mona',
  scheduledAt: new Date('2026-11-01T10:00:00.000Z'),
  startedAt: new Date('2026-11-01T10:30:00.000Z'),
  completedAt: new Date('2026-11-01T12:00:00.000Z'),
  createdAt: new Date('2026-11-01T09:30:00.000Z'),
};

describe('export headers', () => {
  it('starts every export with the UTF-8 BOM Excel needs', () => {
    expect(exportHeader('requests').startsWith('\uFEFF')).toBe(true);
    expect(exportHeader('work-orders').startsWith('\uFEFF')).toBe(true);
  });

  it('writes the declared columns in file order', () => {
    for (const [resource, columns] of [
      ['requests', REQUEST_EXPORT_COLUMNS],
      ['work-orders', WORK_ORDER_EXPORT_COLUMNS],
    ] as const) {
      const line = exportHeader(resource).slice(1).trimEnd();
      expect(line.split(',')).toEqual([...columns]);
    }
  });
});

describe('export rows', () => {
  it('prefers the English category name but falls back to Arabic', () => {
    const cells = requestExportCells(requestRow);
    expect(cells).toHaveLength(REQUEST_EXPORT_COLUMNS.length);
    expect(cells[5]).toBe('Electrical');
    expect(requestExportCells({ ...requestRow, categoryNameEn: null })[5]).toBe('كهرباء');
  });

  it('keeps the work-order row in its declared order', () => {
    const cells = workOrderExportCells(workOrderRow);
    expect(cells).toHaveLength(WORK_ORDER_EXPORT_COLUMNS.length);
    expect(cells[0]).toBe('REQ-000001');
    expect(cells[4]).toBe('Ali; Mona');
    expect(cells[8]).toBeInstanceOf(Date);
  });

  it('quotes a cell that contains a comma, quote, or newline', () => {
    const line = exportLine('requests', {
      ...requestRow,
      title: 'Spark, "smoke"\nreported',
    });

    expect(line).toContain('"Spark, ""smoke""\nreported"');
    expect(line.endsWith('\r\n')).toBe(true);
  });

  it('leaves a missing value as an empty cell, not the word null', () => {
    const line = exportLine('work-orders', {
      ...workOrderRow,
      assignees: null,
      scheduledAt: null,
      startedAt: null,
      completedAt: null,
    });

    expect(line).not.toContain('null');
    expect(line.split(',').length).toBe(WORK_ORDER_EXPORT_COLUMNS.length);
  });
});
