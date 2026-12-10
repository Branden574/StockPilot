/**
 * Tests for the cycle-count PDF's DISCLOSED render cap (finding: the route
 * stopped clamping at 1000 lines, so react-pdf would render an unbounded
 * line set — new OOM/timeout risk). Repo rule: silent caps are bugs,
 * disclosed caps are acceptable — so over the cap the sheet must carry a
 * first-page banner naming exactly what was cut; at or under the cap the
 * sheet renders in full with NO banner.
 */

import { describe, expect, it } from 'vitest';

import { PDF_MAX_LINES, capCountSheetLines, countSheetPartsBanner } from './count-sheet-cap';

describe('capCountSheetLines', () => {
  it('under the cap → full line set, no banner (sheet unchanged)', () => {
    const lines = ['a', 'b', 'c'];

    const res = capCountSheetLines(lines);

    expect(res.lines).toEqual(['a', 'b', 'c']);
    expect(res.banner).toBeNull();
  });

  it('EXACTLY the cap → full sheet, still no banner (≤ 1,000 is untouched)', () => {
    const lines = Array.from({ length: PDF_MAX_LINES }, (_, i) => i);

    const res = capCountSheetLines(lines);

    expect(res.lines).toHaveLength(PDF_MAX_LINES);
    expect(res.banner).toBeNull();
  });

  it('over the cap → first PDF_MAX_LINES lines + the disclosure banner', () => {
    const lines = Array.from({ length: PDF_MAX_LINES + 2345 }, (_, i) => i);

    const res = capCountSheetLines(lines);

    // The rendered prefix is the FIRST max lines of the (pre-sorted) input.
    expect(res.lines).toHaveLength(PDF_MAX_LINES);
    expect(res.lines[0]).toBe(0);
    expect(res.lines[PDF_MAX_LINES - 1]).toBe(PDF_MAX_LINES - 1);
    // Exact disclosure copy, numbers formatted with thousands separators.
    // F14: a count over the cap prints in parts; a sheet rendered without a
    // part is part 1, and says which other parts to print.
    expect(res.banner).toBe(
      'This count prints in 4 parts. This is part 1 (lines 1 to 1,000). Print parts 2, 3 and 4 as well, at the same time.',
    );
  });

  it('keeps the input order (cap must run AFTER the PDF sort, taking the sheet-first prefix)', () => {
    const lines = ['z-biggest-variance', 'm-mid', 'a-smallest'];

    const res = capCountSheetLines(lines, 2);

    expect(res.lines).toEqual(['z-biggest-variance', 'm-mid']);
    expect(res.banner).toBe(
      'This count prints in 2 parts. This is part 1 (lines 1 to 2). Print part 2 as well, at the same time.',
    );
  });

});

describe('countSheetPartsBanner', () => {
  it('names the part, its lines and every other part', () => {
    expect(countSheetPartsBanner({ part: 1, parts: 3, firstLine: 1, lastLine: 10_000 })).toBe(
      'This count prints in 3 parts. This is part 1 (lines 1 to 10,000). Print parts 2 and 3 as well, at the same time.',
    );
    expect(countSheetPartsBanner({ part: 2, parts: 3, firstLine: 10_001, lastLine: 20_000 })).toBe(
      'This count prints in 3 parts. This is part 2 (lines 10,001 to 20,000). Print parts 1 and 3 as well, at the same time.',
    );
    expect(countSheetPartsBanner({ part: 2, parts: 2, firstLine: 10_001, lastLine: 10_001 })).toBe(
      'This count prints in 2 parts. This is part 2 (line 10,001). Print part 1 as well, at the same time.',
    );
    expect(countSheetPartsBanner({ part: 3, parts: 5, firstLine: 20_001, lastLine: 30_000 })).toBe(
      'This count prints in 5 parts. This is part 3 (lines 20,001 to 30,000). Print parts 1, 2, 4 and 5 as well, at the same time.',
    );
  });

  it('is null for a count that prints in one part', () => {
    expect(countSheetPartsBanner({ part: 1, parts: 1, firstLine: 1, lastLine: 18 })).toBeNull();
  });
});
