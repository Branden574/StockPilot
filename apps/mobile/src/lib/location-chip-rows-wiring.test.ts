import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N71: Move stock and put-away (one sheet, move-stock-modal.tsx) draw the
 * destination chips in aisle rows from buildLocationChipRows, not as one wrap
 * in the order the read returned them.
 */
const src = readFileSync(path.resolve(__dirname, '../components/move-stock-modal.tsx'), 'utf8');

describe('move-stock-modal destination chips (N71)', () => {
  it('lays the offered chips out with buildLocationChipRows', () => {
    expect(src).toContain("from '@/lib/location-chip-rows'");
    expect(src).toMatch(/buildLocationChipRows\(destChoices\)/);
  });
  it('no longer maps destChoices straight into one wrap of chips', () => {
    expect(src).not.toMatch(/\{destChoices\.map\(\(d\) => \(/);
  });
  it('still hands the whole offered list to the pick decision', () => {
    expect(src).toMatch(/choices: destChoices,/);
  });
});
