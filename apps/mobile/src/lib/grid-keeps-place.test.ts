import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  anchorRow,
  failedJumpOffset,
  RESTORE_MAX_TRIES,
  restoreStep,
  rowAtColumns,
  shouldRestoreRow,
} from './grid-place-anchor';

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

// Simulator walk D (2026-12-10): at the end of a page the Grid came back 6 to
// 9 rows early. The list kept the measurements of the cards it had replaced,
// so a jump to a row not drawn yet used an average of old and new card
// heights, and every retry made the same short jump.
describe('failedJumpOffset', () => {
  it('estimates the row from the average height of the cards drawn at this size', () => {
    expect(failedJumpOffset({ index: 24, averageItemLength: 1500 })).toBe(36000);
    expect(failedJumpOffset({ index: 0, averageItemLength: 1500 })).toBe(0);
  });
  it('never asks for a negative or unknown offset', () => {
    expect(failedJumpOffset({ index: 5, averageItemLength: 0 })).toBe(0);
    expect(failedJumpOffset({ index: 5, averageItemLength: Number.NaN })).toBe(0);
  });
});

/** Runs the restore against a list that lands on `land(tries)` after each jump. */
function restoreAgainst(
  target: number,
  first: number | null,
  land: (jumps: number) => number | null,
  reported: (step: number) => boolean = () => true,
) {
  let p = { row: target, tries: 0, best: null as number | null, stalls: 0, waits: 0 };
  let seen = first;
  let jumps = 0;
  for (let step = 0; ; step += 1) {
    const r = restoreStep(p, seen, step === 0 || reported(step));
    if (r.stop) return { seen, jumps };
    p = r.next;
    if (r.jump) {
      jumps += 1;
      seen = land(jumps);
    }
  }
}

describe('restoreStep: keeps jumping while the list gets closer', () => {
  // Walk D's log at the largest size: a new list draws about two rows past
  // the last measured one per jump, so row 24 is reached on the 12th jump
  // (the earlier rule gave up after 8 and kept row 11).
  it('reaches a far row that the list nears two rows per jump', () => {
    expect(restoreAgainst(24, 0, (j) => Math.min(24, 2 * j))).toEqual({ seen: 24, jumps: 12 });
  });
  it('stops at once when the row is already on screen', () => {
    expect(restoreAgainst(7, 7, () => 0)).toEqual({ seen: 7, jumps: 0 });
  });
  it('stops after three jumps that get no closer (a row that cannot reach the top)', () => {
    expect(restoreAgainst(24, 23, () => 23)).toEqual({ seen: 23, jumps: 3 });
  });
  it('an empty report between two layouts is not progress', () => {
    expect(restoreAgainst(24, null, () => null).jumps).toBe(3);
  });
  // Walk of the fix, Books under load: the app was busy, the timer ran four
  // steps before the list said where it was, and the restore stopped at row 0.
  it('waits, without counting a stall, while the list has not reported since the jump', () => {
    const slow = (t: number) => t % 4 === 0; // a report every fourth step
    expect(restoreAgainst(22, 0, (j) => Math.min(22, 2 * j), slow)).toEqual({
      seen: 22,
      jumps: 11,
    });
  });
  it('a list that never reports again ends the restore', () => {
    expect(
      restoreAgainst(
        22,
        0,
        () => 2,
        () => false,
      ),
    ).toEqual({ seen: 2, jumps: 1 });
  });
  it('never jumps more than the cap', () => {
    expect(restoreAgainst(1000, 0, (j) => j).jumps).toBe(RESTORE_MAX_TRIES);
  });
});

describe('rowAtColumns: the kept row follows a new column count (N93, walk H)', () => {
  // Walk H, 2026-12-10: at the accessibility sizes the Grid has one column
  // (N93), so a text-size change can also change the column count. The kept
  // row was counted in the old columns: row 25 of a two-column Grid (card 50)
  // was brought back as row 25 of the one-column list (card 25).
  it('two columns to one: the same first card, so twice the row', () => {
    expect(rowAtColumns(25, 2, 1)).toBe(50);
    expect(rowAtColumns(6, 2, 1)).toBe(12);
  });
  it('one column to two: the row that holds that card', () => {
    expect(rowAtColumns(50, 1, 2)).toBe(25);
    expect(rowAtColumns(51, 1, 2)).toBe(25);
  });
  it('other counts (iPad): the row that holds the first card of the old row', () => {
    expect(rowAtColumns(10, 4, 1)).toBe(40);
    expect(rowAtColumns(10, 3, 2)).toBe(15);
    expect(rowAtColumns(7, 2, 3)).toBe(4);
  });
  it('the same column count keeps the row', () => {
    expect(rowAtColumns(9, 2, 2)).toBe(9);
    expect(rowAtColumns(0, 2, 1)).toBe(0);
  });
  it('never asks for a row past the end of the new list (REVIEW-1062)', () => {
    for (let n = 1; n <= 120; n += 1)
      for (let from = 1; from <= 4; from += 1)
        for (let to = 1; to <= 4; to += 1)
          for (let row = 0; row <= Math.ceil(n / from) - 1; row += 1)
            expect(rowAtColumns(row, from, to)).toBeLessThanOrEqual(Math.ceil(n / to) - 1);
  });
  it('a restore step keeps the columns its row is counted in', () => {
    const p = { row: 50, columns: 1, tries: 0, best: null, stalls: 0, waits: 0 };
    expect(restoreStep(p, 3, true).next.columns).toBe(1);
  });
  it('an unknown or invalid count keeps the row', () => {
    expect(rowAtColumns(9, 0, 1)).toBe(9);
    expect(rowAtColumns(9, 2, Number.NaN)).toBe(9);
  });
});

describe('a text-size change that also changes the column count (N93, walk H)', () => {
  const hook = readFileSync(path.resolve(__dirname, 'use-keep-grid-place.ts'), 'utf8');
  it('converts the kept row from the columns it was counted in to the new ones', () => {
    expect(hook).toContain('const target = rowAtColumns(kept, from, columns);');
    expect(hook).toContain('const from = restoring.current?.columns ?? columnsRef.current;');
  });
  // REVIEW-1062 finding 1: the fix depends on the effect order. The columns
  // effect must stay passive, so it runs after the text-size layout effect has
  // read the old column count.
  it('the columns effect is a passive effect: it runs after the text-size layout effect', () => {
    const at = hook.indexOf('columnsRef.current = columns;');
    expect(at).toBeGreaterThan(-1);
    const before = hook.slice(0, at);
    const effect = before.lastIndexOf('React.useEffect(');
    const layout = before.lastIndexOf('React.useLayoutEffect(');
    // The nearest effect that opens before the assignment is a passive one.
    expect(effect).toBeGreaterThan(-1);
    expect(effect).toBeGreaterThan(layout);
    // ...and it is the [columns] effect: no other effect closes in between.
    expect(hook.slice(effect, at)).not.toContain('}, [');
  });
  // REVIEW-1062 finding 2 (iPad): the columns change alone while a restore runs.
  it('a column change alone during a restore recounts the row being brought back', () => {
    expect(hook).toMatch(
      /if \(r && r\.columns !== undefined && r\.columns !== columns\) \{\s*restoring\.current = \{\s*\.\.\.r,\s*row: rowAtColumns\(r\.row, r\.columns, columns\),\s*columns,\s*best: null,\s*stalls: 0,\s*\};/,
    );
  });
  // REVIEW-1062 finding 3: a list that got shorter during the restore ends it
  // instead of throwing in the timer.
  it('a jump the list refuses ends the restore instead of throwing', () => {
    expect(hook).toMatch(
      /try \{\n\s*listRef\.current\?\.scrollToIndex\(\{ index: next\.row, animated: false, viewPosition: 0 \}\);\n\s*\} catch \{\n\s*restoring\.current = null;\n\s*row\.current = null;\n\s*return;\n\s*\}/,
    );
  });
  it('the progress remembers the columns its row is counted in', () => {
    expect(hook).toMatch(/restoring\.current = \{ row: target, columns, tries: 0/);
  });
});

describe('a text-size change starts the Grid list afresh (walk D)', () => {
  const hook = readFileSync(path.resolve(__dirname, 'use-keep-grid-place.ts'), 'utf8');
  it('a failed jump of its own goes to the estimated offset', () => {
    expect(hook).toContain(
      'listRef.current?.scrollToOffset({ offset: failedJumpOffset(info), animated: false });',
    );
    expect(hook).not.toContain('highestMeasuredFrameIndex),');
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
  it('the Grid list is new at each text size, so no old card heights are kept', () => {
    expect(src).toContain("key={`list-${gridMode ? `grid-${gridColumns}-${scaleKey}` : 'list'}`}");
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
