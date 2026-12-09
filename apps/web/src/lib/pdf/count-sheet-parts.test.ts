import { describe, expect, it } from 'vitest';

import { COUNT_SHEET_PART_SIZE, countSheetPartCount, countSheetPartRange } from '@stockpilot/core';

import { PDF_MAX_LINES } from './count-sheet-cap';
import {
  countSheetPart,
  countSheetParts,
  orderCountSheetLines,
  type OrderableCountLine,
} from './count-sheet-parts';

/**
 * F14 (design section 7): a count prints in numbered parts of 1,000 lines
 * over ONE total order, so every line the reader can see is printed exactly
 * once across the parts, row numbers run on from part to part, and a sheet
 * with duplicate or empty SKUs still prints in the same order every time.
 * All names and SKUs are made up.
 */

/** A small deterministic shuffle (no Math.random: a failure must reproduce). */
function shuffled<T>(input: readonly T[], seed = 7): T[] {
  const out = [...input];
  let s = seed;
  for (let i = out.length - 1; i > 0; i -= 1) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function lineId(i: number): string {
  return `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
}

/** n lines with only 50 distinct SKUs (so most SKUs repeat) and some empty. */
function manyLines(n: number): OrderableCountLine[] {
  return Array.from({ length: n }, (_, i) => ({
    lineId: lineId(i),
    sku: i % 97 === 0 ? '' : `LW-${String(i % 50).padStart(4, '0')}`,
    name: i % 3 === 0 ? 'Lab Widget' : `Lab Widget ${i % 7}`,
    expectedQuantity: i % 4,
    countedQuantity: null,
  }));
}

describe('orderCountSheetLines: a total order', () => {
  it('count sheet: SKU, then name, then line id, whatever order the lines came in', () => {
    const lines: OrderableCountLine[] = [
      { lineId: 'c', sku: 'AB-2', name: 'Glue sticks', expectedQuantity: 1 },
      { lineId: 'b', sku: 'AB-10', name: 'Rulers', expectedQuantity: 1 },
      { lineId: 'a', sku: 'AB-2', name: 'Glue sticks', expectedQuantity: 1 },
      { lineId: 'd', sku: 'AB-2', name: 'Erasers', expectedQuantity: 1 },
    ];
    // Numeric collation: AB-2 before AB-10. Duplicate SKU + name falls to the line id.
    expect(orderCountSheetLines(lines, 'count_sheet').map((l) => l.lineId)).toEqual([
      'd',
      'a',
      'c',
      'b',
    ]);
    expect(orderCountSheetLines([...lines].reverse(), 'count_sheet').map((l) => l.lineId)).toEqual([
      'd',
      'a',
      'c',
      'b',
    ]);
  });

  it('variance report: biggest variance first, then SKU, name, line id', () => {
    const lines: OrderableCountLine[] = [
      { lineId: 'a', sku: 'S-1', name: 'A', expectedQuantity: 5, countedQuantity: 5 },
      { lineId: 'b', sku: 'S-1', name: 'A', expectedQuantity: 5, countedQuantity: 2 },
      { lineId: 'c', sku: 'S-0', name: 'A', expectedQuantity: 5, countedQuantity: 8 },
      { lineId: 'd', sku: 'S-2', name: 'A', expectedQuantity: 5, countedQuantity: null },
    ];
    expect(orderCountSheetLines(lines, 'variance_report').map((l) => l.lineId)).toEqual([
      'c',
      'b',
      'a',
      'd',
    ]);
  });

  it('group blocks first (by name, then group id), ungrouped last', () => {
    const lines: OrderableCountLine[] = [
      { lineId: '1', sku: 'A', name: 'Loose', expectedQuantity: 1 },
      { lineId: '2', sku: 'Z', name: 'Size 9', expectedQuantity: 1, groupId: 'g2', groupName: 'Falcons Jersey' },
      { lineId: '3', sku: 'B', name: 'Size 9', expectedQuantity: 1, groupId: 'g1', groupName: 'Falcons Jersey' },
      { lineId: '4', sku: 'C', name: 'Size 10', expectedQuantity: 1, groupId: 'g3', groupName: 'Apex Runner 10' },
      { lineId: '5', sku: 'D', name: 'Size 11', expectedQuantity: 1, groupId: 'g4', groupName: 'Apex Runner 9' },
    ];
    expect(orderCountSheetLines(shuffled(lines), 'count_sheet').map((l) => l.lineId)).toEqual([
      '5',
      '4',
      '3',
      '2',
      '1',
    ]);
  });

  it('is the same for any input order (shuffled, duplicate and empty SKUs)', () => {
    const lines = manyLines(3000);
    const once = orderCountSheetLines(lines, 'count_sheet').map((l) => l.lineId);
    expect(orderCountSheetLines(shuffled(lines, 3), 'count_sheet').map((l) => l.lineId)).toEqual(once);
    expect(orderCountSheetLines(shuffled(lines, 11), 'count_sheet').map((l) => l.lineId)).toEqual(once);
    // Ordering an ordered slice changes nothing (a part renders in this order too).
    const ordered = orderCountSheetLines(lines, 'count_sheet');
    const slice = ordered.slice(1000, 2000);
    expect(orderCountSheetLines(shuffled(slice), 'count_sheet')).toEqual(slice);
  });
});

describe('countSheetParts: every line once, in order, across the parts', () => {
  for (const n of [0, 1, 999, 1_000, 1_001, 2_000, 2_001, 10_000, 10_001, 50_000]) {
    it(`${n} lines`, () => {
      const input = shuffled(manyLines(n), n + 1);
      const ordered = orderCountSheetLines(input, 'count_sheet');
      const parts = countSheetParts(ordered);
      const expectedParts = Math.max(1, Math.ceil(n / PDF_MAX_LINES));
      expect(parts).toHaveLength(expectedParts);

      // The union of the parts' line ids is the input's ids, each once, in order.
      const union = parts.flatMap((p) => p.lines.map((l) => l.lineId));
      expect(union).toEqual(ordered.map((l) => l.lineId));
      expect(new Set(union).size).toBe(n);
      expect([...union].sort()).toEqual(input.map((l) => l.lineId).sort());

      // Row numbers run on from part to part; no part is over the size.
      let next = 1;
      parts.forEach((p, i) => {
        expect(p.part).toBe(i + 1);
        expect(p.parts).toBe(expectedParts);
        expect(p.lineTotal).toBe(n);
        expect(p.lines.length).toBeLessThanOrEqual(PDF_MAX_LINES);
        if (n > 0) {
          expect(p.firstLine).toBe(next);
          expect(p.lastLine).toBe(next + p.lines.length - 1);
          next = p.lastLine + 1;
        }
      });
    });
  }

  it('countSheetPart(k) is the k-th of countSheetParts, and null out of range', () => {
    const ordered = orderCountSheetLines(manyLines(2_001), 'count_sheet');
    const all = countSheetParts(ordered);
    for (const k of [1, 2, 3]) {
      const one = countSheetPart(ordered, k)!;
      expect(one.lines.map((l) => l.lineId)).toEqual(all[k - 1]!.lines.map((l) => l.lineId));
      expect([one.firstLine, one.lastLine, one.parts]).toEqual([
        all[k - 1]!.firstLine,
        all[k - 1]!.lastLine,
        3,
      ]);
    }
    expect(countSheetPart(ordered, 4)).toBeNull();
    expect(countSheetPart(ordered, 0)).toBeNull();
  });

  it('names the group blocks that continue into another part', () => {
    const lines: OrderableCountLine[] = [
      ...Array.from({ length: 3 }, (_, i) => ({
        lineId: `a${i}`,
        sku: `A-${i}`,
        name: 'Size',
        expectedQuantity: 1,
        groupId: 'g1',
        groupName: 'Apex Runner',
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        lineId: `b${i}`,
        sku: `B-${i}`,
        name: 'Size',
        expectedQuantity: 1,
        groupId: 'g2',
        groupName: 'Brook Trainer',
      })),
      { lineId: 'u0', sku: 'U-0', name: 'Loose', expectedQuantity: 1 },
    ];
    const ordered = orderCountSheetLines(lines, 'count_sheet');
    const parts = countSheetParts(ordered, 2);
    expect(parts.map((p) => p.lines.map((l) => l.lineId))).toEqual([
      ['a0', 'a1'],
      ['a2', 'b0'],
      ['b1', 'u0'],
    ]);
    expect(parts.map((p) => p.continuingGroupKeys)).toEqual([['g1'], ['g1', 'g2'], ['g2']]);
    expect(parts.every((p) => p.grouped)).toBe(true);
  });

  it('a part is exactly the one-render limit of the sheet', () => {
    expect(COUNT_SHEET_PART_SIZE).toBe(PDF_MAX_LINES);
  });

  it('at the default size the parts are the shared part math (core), line for line', () => {
    for (const n of [0, 1, 1_000, 1_001, 2_500]) {
      const ordered = orderCountSheetLines(manyLines(n), 'count_sheet');
      const parts = countSheetParts(ordered);
      expect(parts).toHaveLength(countSheetPartCount(n));
      for (const p of parts) {
        const r = countSheetPartRange(p.part, n)!;
        expect([p.firstLine, p.lastLine, p.lines.length]).toEqual([r.firstLine, r.lastLine, r.end - r.start]);
      }
    }
  });
});
