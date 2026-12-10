import { describe, expect, it } from 'vitest';

import { clampCellText } from './cycle-count';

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
