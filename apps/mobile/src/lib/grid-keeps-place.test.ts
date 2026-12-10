import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { anchorRow, shouldRestoreRow } from './grid-place-anchor';

/**
 * THE GRID KEEPS ITS PLACE AT A NEW TEXT SIZE (docket N66).
 *
 * Simulator walk C (2026-12-09): a live text-size change on the Books Grid
 * left the list on other books; the Items Grid moved the same way. The list
 * kept its offset in points while every card changed height. The first card
 * on screen is remembered and its row brought back to the top. The phone
 * suite has no renderer: the move itself is shown by a simulator run.
 */

const v = (index: number | null, isViewable = true) => ({ index, isViewable });

describe('anchorRow', () => {
  it('is the row of the first card on screen, in a two-column Grid', () => {
    expect(anchorRow([v(9), v(8), v(10), v(11)], 2)).toBe(4);
  });
  it('counts rows by the column count', () => {
    expect(anchorRow([v(9)], 3)).toBe(3);
    expect(anchorRow([v(9)], 1)).toBe(9);
  });
  it('ignores cards that are not on screen and unknown indexes', () => {
    expect(anchorRow([v(2, false), v(null), v(7)], 2)).toBe(3);
  });
  it('is null with nothing on screen', () => {
    expect(anchorRow([], 2)).toBeNull();
    expect(anchorRow([v(4, false)], 2)).toBeNull();
  });
});

describe('shouldRestoreRow', () => {
  it('moves the list only when it was past its first row', () => {
    expect(shouldRestoreRow(null)).toBe(false);
    expect(shouldRestoreRow(0)).toBe(false);
    expect(shouldRestoreRow(3)).toBe(true);
  });
});

const read = (p: string) =>
  readFileSync(path.resolve(__dirname, '../..', p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe.each([
  ['Items', 'app/(drawer)/(tabs)/inventory.tsx', 'GroupedRow'],
  ['Books', 'app/(drawer)/(tabs)/books.tsx', 'BookGroupedRow'],
] as const)('%s Grid keeps its place (N66)', (_label, file, rowType) => {
  const src = read(file);
  it('keeps the Grid on the same cards when the text size changes', () => {
    expect(src).toContain(
      `const keepGridPlace = useKeepGridPlace<${rowType}>({\n    listRef,\n    scaleKey,\n    columns: gridColumns,\n    enabled: gridMode,\n  });`,
    );
  });
  it('the Grid reports what is on screen; the Table does not', () => {
    expect(src).toContain(
      'onViewableItemsChanged={gridMode ? keepGridPlace.onViewableItemsChanged : undefined}',
    );
    expect(src).toContain(
      'viewabilityConfig={gridMode ? keepGridPlace.viewabilityConfig : undefined}',
    );
  });
  it('its own scroll failures are handled first, then the group reveal', () => {
    expect(src).toContain('onScrollToIndexFailed={onGridScrollFailed}');
    expect(src).toMatch(
      /const onGridScrollFailed = React\.useCallback\(\s*\(info: \{ index: number; highestMeasuredFrameIndex: number; averageItemLength: number \}\) => \{\s*if \(!keepGridPlace\.onScrollToIndexFailed\(info\)\) onRevealScrollFailed\(info\);\s*\},\s*\[keepGridPlace, onRevealScrollFailed\],\s*\);/,
    );
  });
});
