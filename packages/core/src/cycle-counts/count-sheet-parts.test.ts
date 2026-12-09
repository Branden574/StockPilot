import { describe, expect, it } from 'vitest';

import {
  COUNT_SHEET_PART_MAX,
  COUNT_SHEET_PART_SIZE,
  COUNT_SHEET_PRINT_TOGETHER_COPY,
  countSheetPartCount,
  countSheetPartLabel,
  countSheetPartLinesLabel,
  countSheetPartRange,
  parseCountSheetPart,
} from './count-sheet-parts';

describe('constants', () => {
  it('prints 1,000 lines a part (the PDF render limit) and accepts parts 1 to 9,999', () => {
    expect(COUNT_SHEET_PART_SIZE).toBe(1_000);
    expect(COUNT_SHEET_PART_MAX).toBe(9_999);
    expect(COUNT_SHEET_PRINT_TOGETHER_COPY).toBe('Print all parts together. Each part shows when it was made.');
  });
});

describe('countSheetPartCount', () => {
  it.each([
    [0, 1],
    [1, 1],
    [999, 1],
    [1_000, 1],
    [1_001, 2],
    [2_000, 2],
    [2_001, 3],
    [10_000, 10],
    [50_000, 50],
  ])('%i lines -> %i part(s)', (lines, parts) => {
    expect(countSheetPartCount(lines)).toBe(parts);
  });

  it('treats a nonsense line count as one part', () => {
    expect(countSheetPartCount(-4)).toBe(1);
    expect(countSheetPartCount(Number.NaN)).toBe(1);
  });
});

describe('countSheetPartRange', () => {
  it('gives the 1-based line numbers and the slice bounds of a part', () => {
    expect(countSheetPartRange(1, 2_451)).toEqual({
      part: 1,
      parts: 3,
      firstLine: 1,
      lastLine: 1_000,
      start: 0,
      end: 1_000,
    });
    expect(countSheetPartRange(2, 2_451)).toEqual({
      part: 2,
      parts: 3,
      firstLine: 1_001,
      lastLine: 2_000,
      start: 1_000,
      end: 2_000,
    });
    expect(countSheetPartRange(3, 2_451)).toEqual({
      part: 3,
      parts: 3,
      firstLine: 2_001,
      lastLine: 2_451,
      start: 2_000,
      end: 2_451,
    });
    // 50,000 lines: 50 parts, the last one lines 49,001 to 50,000.
    expect(countSheetPartRange(50, 50_000)).toMatchObject({ parts: 50, firstLine: 49_001, lastLine: 50_000 });
  });

  it('gives null for a part that does not exist', () => {
    expect(countSheetPartRange(0, 100)).toBeNull();
    expect(countSheetPartRange(2, 1_000)).toBeNull();
    expect(countSheetPartRange(3, 1_001)).toBeNull();
    expect(countSheetPartRange(51, 50_000)).toBeNull();
    expect(countSheetPartRange(1.5, 2_000)).toBeNull();
    expect(countSheetPartRange(-1, 2_000)).toBeNull();
  });

  it('gives part 1 of an empty count as an empty range', () => {
    expect(countSheetPartRange(1, 0)).toEqual({ part: 1, parts: 1, firstLine: 0, lastLine: 0, start: 0, end: 0 });
  });

  it.each([999, 1_000, 1_001, 2_000, 2_001, 9_999, 10_000, 10_001, 50_000])(
    'the parts of %i lines cover every line exactly once, in order',
    (lineCount) => {
      const parts = countSheetPartCount(lineCount);
      const seen: number[] = [];
      for (let p = 1; p <= parts; p++) {
        const r = countSheetPartRange(p, lineCount);
        expect(r).not.toBeNull();
        for (let i = r!.start; i < r!.end; i++) seen.push(i);
        expect(r!.end - r!.start).toBeLessThanOrEqual(COUNT_SHEET_PART_SIZE);
        expect(r!.firstLine).toBe(r!.start + 1);
        expect(r!.lastLine).toBe(r!.end);
      }
      expect(seen.length).toBe(lineCount);
      seen.forEach((v, i) => expect(v).toBe(i));
      expect(countSheetPartRange(parts + 1, lineCount)).toBeNull();
    },
  );
});

describe('parseCountSheetPart (the form check, before any data is read)', () => {
  it('treats an absent part as "no part asked for"', () => {
    expect(parseCountSheetPart(null)).toEqual({ ok: true, part: null });
    expect(parseCountSheetPart(undefined)).toEqual({ ok: true, part: null });
  });

  it('accepts whole numbers 1 to 9,999', () => {
    expect(parseCountSheetPart('1')).toEqual({ ok: true, part: 1 });
    expect(parseCountSheetPart('3')).toEqual({ ok: true, part: 3 });
    expect(parseCountSheetPart('9999')).toEqual({ ok: true, part: 9_999 });
  });

  it('refuses every other form', () => {
    for (const bad of ['', ' ', 'abc', '0', '-1', '10000', '1.5', '1e2', '01', '+2', ' 2', '2 ', '0x2']) {
      expect(parseCountSheetPart(bad)).toEqual({ ok: false });
    }
  });
});

describe('labels', () => {
  it('names a part and its lines', () => {
    expect(countSheetPartLabel(1, 3)).toBe('Part 1 of 3');
    expect(countSheetPartLinesLabel(countSheetPartRange(2, 2_451)!)).toBe('Lines 1,001 to 2,000');
    expect(countSheetPartLinesLabel(countSheetPartRange(3, 2_451)!)).toBe('Lines 2,001 to 2,451');
    expect(countSheetPartLabel(12, 50)).toBe('Part 12 of 50');
  });
});
