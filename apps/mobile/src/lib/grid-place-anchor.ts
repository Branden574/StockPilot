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
