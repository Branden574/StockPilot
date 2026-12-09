import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { fontScaleKey, gridCellKey } from './dynamic-type-layout';

/**
 * THE GRID'S CARDS MEASURE THEIR TEXT AGAIN AT A NEW TEXT SIZE (docket N58).
 *
 * After a live text-size change the Table rows on Items and Books remount
 * (each row is keyed on `scaleKey`), but the Grid's photo cards kept the size
 * they were measured at and drew every line clipped until the tab was opened
 * again (walk N57, books-grid-ax5-top). The Grid's cells are keyed on the text
 * size too, through the list's keyExtractor, so a new size mounts fresh cards
 * while the list keeps its place. The Table keeps its own keys.
 *
 * These read the source: the phone suite has no renderer. The relayout itself
 * is shown by a simulator run (see the pull request).
 */

describe('gridCellKey', () => {
  it('differs between two text sizes and is stable for one', () => {
    expect(gridCellKey('item-1', fontScaleKey(1))).toBe(gridCellKey('item-1', fontScaleKey(1)));
    expect(gridCellKey('item-1', fontScaleKey(1))).not.toBe(
      gridCellKey('item-1', fontScaleKey(3.12)),
    );
  });

  it('keeps two rows apart at one size', () => {
    expect(gridCellKey('a', '1.000')).not.toBe(gridCellKey('b', '1.000'));
  });
});

const read = (p: string) =>
  readFileSync(path.resolve(__dirname, '../..', p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe.each([
  ['Items', 'app/(drawer)/(tabs)/inventory.tsx', 'keyExtractor'],
  ['Books', 'app/(drawer)/(tabs)/books.tsx', 'groupedKeyExtractor'],
] as const)('%s Grid after a live text-size change (N58)', (_label, file, tableExtractor) => {
  const src = read(file);
  it('keys the Grid cells on the text size', () => {
    expect(src).toMatch(
      /const gridKeyExtractor = React\.useCallback\(\s*\(r: \w+\): string => gridCellKey\(r\.key, scaleKey\),\s*\[scaleKey\],\s*\);/,
    );
  });
  it('the list uses it in Grid mode and keeps the Table key otherwise', () => {
    expect(src).toContain(`keyExtractor={gridMode ? gridKeyExtractor : ${tableExtractor}}`);
  });
});
