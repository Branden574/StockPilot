import { describe, expect, it } from 'vitest';

import { CC_ROWS_PER_CHUNK, clampCellText, countSheetRowChunks } from './cycle-count';

describe('clampCellText (N63 follow-up)', () => {
  it('leaves text at or under the cap alone', () => {
    expect(clampCellText('Glue sticks', 11)).toBe('Glue sticks');
    expect(clampCellText('', 5)).toBe('');
  });

  it('cuts longer text to the cap, ending in an ellipsis', () => {
    expect(clampCellText('abcdefghij', 5)).toBe('abcd…');
    expect(Array.from(clampCellText('x'.repeat(5_000), 500))).toHaveLength(500);
  });

  it('never cuts a character in half, and drops a trailing space before the ellipsis', () => {
    expect(clampCellText('ab😀😀😀', 4)).toBe('ab😀…');
    expect(clampCellText('abc def', 5)).toBe('abc…');
  });
});

describe('countSheetRowChunks (N84)', () => {
  it('cuts rows into runs of CC_ROWS_PER_CHUNK with their offsets, losing and repeating none', () => {
    const rows = Array.from({ length: CC_ROWS_PER_CHUNK * 2 + 3 }, (_, i) => i);
    const chunks = countSheetRowChunks(rows);
    expect(chunks.map((c) => [c.start, c.lines.length])).toEqual([
      [0, CC_ROWS_PER_CHUNK],
      [CC_ROWS_PER_CHUNK, CC_ROWS_PER_CHUNK],
      [CC_ROWS_PER_CHUNK * 2, 3],
    ]);
    expect(chunks.flatMap((c) => c.lines)).toEqual(rows);
    expect(countSheetRowChunks([])).toEqual([]);
  });

  it('keeps a chunk of the tallest possible rows under 16,384 pt', () => {
    // About 400 pt is the tallest row at the cell caps (measured: capital Ws).
    expect(CC_ROWS_PER_CHUNK * 400).toBeLessThan(16_384 / 1.5);
  });
});
