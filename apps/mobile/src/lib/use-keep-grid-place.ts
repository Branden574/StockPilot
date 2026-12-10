import * as React from 'react';
import type { FlatList, ViewToken } from 'react-native';

import {
  anchorRow,
  failedJumpOffset,
  type RestoreProgress,
  restoreStep,
  rowAtColumns,
  shouldRestoreRow,
} from './grid-place-anchor';

/** Time for the cards to lay out (and the list to report) between tries. */
const STEP_MS = 120;

/**
 * Keeps the Grid on the same cards across a live text-size change (docket
 * N66; the rule is in grid-place-anchor.ts). Items and Books use it for the
 * Grid only; the Table is unchanged.
 *
 * - `onViewableItemsChanged` and `viewabilityConfig` go on the Grid's
 *   FlatList. They are stable for the life of the screen (a FlatList refuses
 *   a new onViewableItemsChanged while mounted); the Grid's FlatList mounts
 *   afresh whenever the look, the column count or the text size changes.
 * - The Grid's list key carries the text size (walk D, 2026-12-10). A list
 *   kept across the change kept the heights of the cards it replaced: a jump
 *   to a row not drawn yet used the average of old and new heights, landed
 *   6 to 9 rows short at the end of a page, and every retry made the same
 *   jump. A new list measures only cards of the new size.
 * - When `scaleKey` changes, the row that was first on screen is brought back
 *   to the top. The new cards have heights the list has not measured, so a
 *   jump can land near the row rather than on it: the list's own report of
 *   the row now on screen is checked after each jump and the jump asked again
 *   (the cards near the row are measured by then), for as long as each jump
 *   brings the list closer (restoreStep). While this runs, the row to keep is
 *   not replaced.
 * - `onScrollToIndexFailed` answers true for a failure of its own jump (a row
 *   past the measured ones): it moves to about where the row is
 *   (failedJumpOffset); the list can only go as far as it has drawn, so a far
 *   row is reached a few rows per jump. Any other failure is the caller's.
 */
export function useKeepGridPlace<T>(opts: {
  listRef: React.RefObject<FlatList<T> | null>;
  scaleKey: string;
  columns: number;
  enabled: boolean;
}): {
  onViewableItemsChanged: (info: { viewableItems: ViewToken<T>[] }) => void;
  viewabilityConfig: { itemVisiblePercentThreshold: number };
  onScrollToIndexFailed: (info: {
    index: number;
    highestMeasuredFrameIndex: number;
    averageItemLength: number;
  }) => boolean;
} {
  const { listRef, scaleKey, columns, enabled } = opts;
  // The row to keep (first on screen), and the row the list last reported.
  const row = React.useRef<number | null>(null);
  const seen = React.useRef<number | null>(null);
  // The list has reported what is on screen since the last jump.
  const reported = React.useRef(false);
  const columnsRef = React.useRef(columns);
  const restoring = React.useRef<RestoreProgress | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    columnsRef.current = columns;
    // A new column count mounts a new list at its top; nothing to keep.
    row.current = null;
    seen.current = null;
  }, [columns]);

  const [onViewableItemsChanged] = React.useState(
    () =>
      ({ viewableItems }: { viewableItems: ViewToken<T>[] }) => {
        seen.current = anchorRow(viewableItems, columnsRef.current);
        reported.current = true;
        // An empty report (the cards between two layouts) keeps the last row.
        if (!restoring.current && seen.current !== null) row.current = seen.current;
      },
  );
  const [viewabilityConfig] = React.useState(() => ({ itemVisiblePercentThreshold: 1 }));

  // One step of bringing the row back; it schedules the next one itself.
  const [step] = React.useState(() => {
    const run = () => {
      timer.current = null;
      const r = restoring.current;
      if (!r) return;
      const { stop, jump, next } = restoreStep(r, seen.current, reported.current);
      if (stop) {
        restoring.current = null;
        row.current = seen.current ?? r.row;
        return;
      }
      restoring.current = next;
      if (jump) {
        reported.current = false;
        listRef.current?.scrollToIndex({ index: next.row, animated: false, viewPosition: 0 });
      }
      timer.current = setTimeout(run, STEP_MS);
    };
    return run;
  });

  const first = React.useRef(true);
  React.useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!enabled) return;
    // A change during a change keeps the first row asked for.
    const kept = restoring.current?.row ?? row.current;
    if (kept === null) return;
    // The text size can change the column count too (N93: one column at the
    // accessibility sizes). The kept row is counted in the columns of the old
    // list (columnsRef is not updated yet: layout effects run before the
    // columns effect), so it becomes the row of the same first card in the
    // new columns (walk H, 2026-12-10).
    const from = restoring.current?.columns ?? columnsRef.current;
    const target = rowAtColumns(kept, from, columns);
    if (!shouldRestoreRow(target)) return;
    if (timer.current) clearTimeout(timer.current);
    restoring.current = { row: target, columns, tries: 0, best: null, stalls: 0, waits: 0 };
    // What the list reported before the change describes the old cards: only
    // a report about the new ones says the row is back.
    seen.current = null;
    timer.current = setTimeout(step, STEP_MS);
    // Only a new text size moves the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scaleKey]);

  React.useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const onScrollToIndexFailed = React.useCallback(
    (info: { index: number; highestMeasuredFrameIndex: number; averageItemLength: number }) => {
      const r = restoring.current;
      if (!r || info.index !== r.row) return false;
      listRef.current?.scrollToOffset({ offset: failedJumpOffset(info), animated: false });
      return true;
    },
    [listRef],
  );

  return React.useMemo(
    () => ({ onViewableItemsChanged, viewabilityConfig, onScrollToIndexFailed }),
    [onViewableItemsChanged, viewabilityConfig, onScrollToIndexFailed],
  );
}
