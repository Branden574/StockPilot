/**
 * THE GRID KEEPS ITS PLACE AT A NEW TEXT SIZE (docket N66).
 *
 * A live text-size change mounts fresh Grid cards (N58, gridCellKey), and
 * every card gets taller or shorter. The list kept its scroll OFFSET in
 * points, so the cards under the finger were no longer the ones that had
 * been on screen: on the Books Grid, largest and back showed other books
 * (simulator walk C, 2026-12-09), and the Items Grid moved the same way.
 * The list now remembers the first card on screen and, after the change,
 * brings that card's row back to the top.
 *
 * Pure: no React Native import.
 */

/** What the list reports for a card on screen (FlatList's ViewToken, the part read here). */
export interface ViewableLike {
  index: number | null;
  isViewable: boolean;
}

/**
 * The ROW to bring back: the row of the first card on screen. A Grid's
 * FlatList reports CARD indexes in onViewableItemsChanged (row * columns +
 * column) but scrolls by ROW index (scrollToIndex), so the card index is
 * divided by the column count. Null when nothing is on screen.
 */
export function anchorRow(viewable: readonly ViewableLike[], columns: number): number | null {
  let first: number | null = null;
  for (const v of viewable) {
    if (!v.isViewable || v.index === null || v.index < 0) continue;
    if (first === null || v.index < first) first = v.index;
  }
  if (first === null) return null;
  return Math.floor(first / Math.max(1, Math.floor(columns)));
}

/**
 * Whether the list should be moved after a text-size change: only when it had
 * scrolled past its first row. A list at its top stays where it is.
 */
export function shouldRestoreRow(row: number | null): row is number {
  return row !== null && row > 0;
}

/**
 * Where to jump when the row to bring back is not drawn yet (FlatList's
 * onScrollToIndexFailed): about where it is, from the average height of the
 * cards measured so far. The Grid's list is new at each text size (its key
 * carries the size), so that average holds only cards of the new size; the
 * list that was kept used an average of old and new heights and fell 6 to 9
 * rows short at the end of a page (simulator walk D, 2026-12-10).
 */
export function failedJumpOffset(info: { index: number; averageItemLength: number }): number {
  const offset = info.averageItemLength * info.index;
  return Number.isFinite(offset) && offset > 0 ? offset : 0;
}

/**
 * The row to bring back when the column count changed with the text size
 * (N93: one column at the accessibility sizes). A row is counted in the
 * columns of the list it came from, so it is turned back into its first card
 * and that card's row in the new columns is the one brought back. Walk H,
 * 2026-12-10: without this, row 25 of a two-column Grid (card 50) came back
 * as row 25 of the one-column list (card 25). An unknown count keeps the row.
 */
export function rowAtColumns(row: number, fromColumns: number, toColumns: number): number {
  const from = Math.floor(fromColumns);
  const to = Math.floor(toColumns);
  if (!(from >= 1) || !(to >= 1) || from === to) return row;
  return Math.floor((row * from) / to);
}

/** A restore in progress: the row to bring back, the jumps made, the closest row seen. */
export interface RestoreProgress {
  row: number;
  /** The column count `row` (and `best`) are counted in: the list being restored. */
  columns?: number;
  tries: number;
  best: number | null;
  stalls: number;
  /** Steps in a row with no report from the list since the last jump. */
  waits: number;
}

/** At most this many jumps (about 5 s at one jump per 120 ms). */
export const RESTORE_MAX_TRIES = 40;
/** Stop after this many steps in a row with no report from the list (about 3 s). */
export const RESTORE_MAX_WAITS = 25;
/** Stop after this many jumps in a row that bring the list no closer. */
export const RESTORE_STALL_TRIES = 3;

/**
 * After a jump, with the row the list now shows first: stop, jump again, or
 * wait. A new list measures cards only as it draws them, so a far row is
 * reached a few rows per jump (simulator walk D: about two rows per jump at
 * the largest size); a fixed count of 8 gave up at row 11 of 24. The restore
 * goes on while each jump brings the list closer, and stops when the row is
 * first on screen, after three jumps that do not (a row near the end of a
 * page that cannot reach the top), or at the cap. `fresh` says the list has
 * reported what is on screen since the last jump: a busy phone can run the
 * next step first, and a step with nothing new only waits (never a stall; a
 * list silent for about 3 s ends the restore).
 */
export function restoreStep(
  p: RestoreProgress,
  seen: number | null,
  fresh: boolean,
): { stop: boolean; jump: boolean; next: RestoreProgress } {
  if (seen === p.row) return { stop: true, jump: false, next: p };
  if (p.tries > 0 && !fresh) {
    const next = { ...p, waits: p.waits + 1 };
    return { stop: next.waits >= RESTORE_MAX_WAITS, jump: false, next };
  }
  const gap = seen === null ? null : Math.abs(seen - p.row);
  const bestGap = p.best === null ? null : Math.abs(p.best - p.row);
  const closer = gap !== null && (bestGap === null || gap < bestGap);
  // The first look comes before any jump: it is never a stall.
  const stalls = closer || p.tries === 0 ? 0 : p.stalls + 1;
  const next = { ...p, tries: p.tries + 1, best: closer ? seen : p.best, stalls, waits: 0 };
  const stop = p.tries >= RESTORE_MAX_TRIES || stalls >= RESTORE_STALL_TRIES;
  return { stop, jump: !stop, next };
}
