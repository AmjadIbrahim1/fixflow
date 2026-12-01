import { describe, expect, it } from 'vitest';

import { buildExportFilters, decodeExportCursor, encodeExportCursor } from './export-rows.js';

/**
 * The export query's *pure* half (P9-T3).
 *
 * The SQL itself is proved by the API integration suite against real PostgreSQL;
 * what is tested here is the part that gets the visibility rule wrong when it is
 * wrong — which filters the caller's own scope adds, and the cursor that makes a
 * 100 000-row read stable.
 *
 * The scope rules are the security boundary, so they are asserted where they are
 * decided rather than inferred from an endpoint's response.
 */

const TENANT = '01a21d2a-1d58-723f-9edc-5dba74a3905e';
const MEMBER = '01a21d2a-1d58-723f-9edc-5dba74a3905f';

/** A caller holding `request.view_all`: the whole tenant is theirs to export. */
const staff = { tenantId: TENANT, membershipId: MEMBER, seesEverything: true };
/** A resident: only their own rows, whatever the query string asks for. */
const resident = { tenantId: TENANT, membershipId: MEMBER, seesEverything: false };

describe('buildExportFilters', () => {
  it('applies the scope before the query string in both directions', () => {
    // A resident who asks for another member's rows still gets their own; a
    // resident who passes no filter still gets only their own.
    expect(buildExportFilters(resident, {}).scopeToMember).toBe(MEMBER);
    expect(buildExportFilters(resident, { mine: true }).scopeToMember).toBe(MEMBER);
    expect(buildExportFilters(staff, {}).scopeToMember).toBeNull();
    expect(buildExportFilters(staff, { mine: true }).scopeToMember).toBe(MEMBER);
  });

  it('carries every list filter the queue supports', () => {
    const filters = buildExportFilters(staff, {
      status: 'pending',
      priority: 'critical',
      categoryId: '01a21d2a-1d58-723f-9edc-5dba74a39060',
      unitId: '01a21d2a-1d58-723f-9edc-5dba74a39061',
      propertyId: '01a21d2a-1d58-723f-9edc-5dba74a39062',
      requesterId: '01a21d2a-1d58-723f-9edc-5dba74a39063',
      q: 'leak',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
    });

    expect(filters).toEqual({
      scopeToMember: null,
      status: 'pending',
      priority: 'critical',
      categoryId: '01a21d2a-1d58-723f-9edc-5dba74a39060',
      unitId: '01a21d2a-1d58-723f-9edc-5dba74a39061',
      propertyId: '01a21d2a-1d58-723f-9edc-5dba74a39062',
      requesterId: '01a21d2a-1d58-723f-9edc-5dba74a39063',
      q: 'leak',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-12-01T00:00:00.000Z',
    });
  });

  it('ignores an empty search instead of matching everything on "%%"', () => {
    // `q: ''` reaching `ilike '%%'` would look like a filter and behave like none,
    // which is the quiet kind of wrong.
    expect(buildExportFilters(staff, { q: '   ' }).q).toBeUndefined();
  });
});

describe('export cursors', () => {
  it('round-trips the (createdAt, id) pair the keyset orders by', () => {
    const at = new Date('2026-12-01T09:30:00.000Z');
    const encoded = encodeExportCursor(at, '01a21d2a-1d58-723f-9edc-5dba74a39064');
    expect(decodeExportCursor(encoded)).toEqual({
      createdAt: at,
      id: '01a21d2a-1d58-723f-9edc-5dba74a39064',
    });
  });

  it('refuses a malformed cursor instead of starting from the top', () => {
    // Silently restarting would make a 120 000-row tenant loop forever on the same
    // 5 000 rows; a corrupt cursor has to be an error the caller sees.
    expect(() => decodeExportCursor('not-a-cursor')).toThrow(/cursor/i);
    expect(() => decodeExportCursor('')).toThrow(/cursor/i);
  });
});
