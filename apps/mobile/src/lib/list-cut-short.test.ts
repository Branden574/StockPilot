import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CUT_SHORT_LISTS, firstRows, type CutShortKey } from './list-cut-short';

const MOBILE_ROOT = path.resolve(__dirname, '../..');

describe('firstRows: a list is cut only when the read came back with a row more than shown', () => {
  const list = { limit: 3, line: 'Showing the first 3 things.' };
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i }));

  it('exactly the limit is not cut', () => {
    const r = firstRows(rows(3), list);
    expect(r.rows).toHaveLength(3);
    expect(r.cut).toBe(false);
  });

  it('fewer than the limit is not cut', () => {
    expect(firstRows(rows(2), list)).toEqual({ rows: rows(2), cut: false });
    expect(firstRows(null, list)).toEqual({ rows: [], cut: false });
  });

  it('one row more than the limit is cut, and only the first rows in order stay', () => {
    const r = firstRows(rows(4), list);
    expect(r.cut).toBe(true);
    expect(r.rows).toEqual(rows(3));
  });
});

describe('the approved lines, character for character, and each screen real limit', () => {
  const expected: Record<CutShortKey, [number, string]> = {
    audit: [200, 'Showing the first 200 audit entries.'],
    racks: [200, 'Showing the first 200 racks.'],
    unitsOfMeasure: [200, 'Showing the first 200 units of measure.'],
    customers: [200, 'Showing the first 200 customers.'],
    notifications: [100, 'Showing the first 100 notifications.'],
    events: [100, 'Showing the first 100 events.'],
    movements: [100, 'Showing the first 100 movements.'],
    procedures: [100, 'Showing the first 100 procedures.'],
    // B24 (owner's delegation 2026-12-08, DECISIONS-MADE): the list is newest first.
    rentals: [100, 'Showing the 100 most recent rentals.'],
  };

  for (const [key, [limit, line]] of Object.entries(expected)) {
    it(`${key}`, () => {
      expect(CUT_SHORT_LISTS[key as CutShortKey]).toEqual({ limit, line });
    });
  }

  // Each screen reads one row more than it shows (the limit it always had),
  // draws the line only for a cut list, and keeps its read under the org.
  const screens: Record<CutShortKey, string> = {
    audit: 'app/(drawer)/admin/audit.tsx',
    racks: 'app/(drawer)/admin/bins.tsx',
    unitsOfMeasure: 'app/(drawer)/admin/uom-conversions.tsx',
    customers: 'app/(drawer)/customers.tsx',
    notifications: 'app/(drawer)/notifications.tsx',
    events: 'app/(drawer)/schedule.tsx',
    movements: 'src/screens/movements.tsx',
    procedures: 'src/screens/procedures.tsx',
    rentals: 'src/screens/rentals.tsx',
  };
  for (const [key, file] of Object.entries(screens)) {
    it(`${file} reads limit + 1, shows the first rows, and says so only when cut`, () => {
      const code = readFileSync(path.join(MOBILE_ROOT, file), 'utf8').replace(/\s+/g, ' ');
      const k = key as CutShortKey;
      const limit = CUT_SHORT_LISTS[k].limit;
      expect(code).toContain(`.limit(CUT_SHORT_LISTS.${k}.limit + 1)`);
      expect(code).not.toContain(`.limit(${limit})`);
      expect(code).toContain(`CUT_SHORT_LISTS.${k}`);
      expect(code).toContain('firstRows(');
      expect(code).toContain('<CutShortNote');
      expect(code).toMatch(/\.eq\('organization_id', (orgId|activeOrgId)\)/);
    });
  }
});
