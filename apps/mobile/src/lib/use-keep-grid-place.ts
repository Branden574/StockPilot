import * as React from 'react';
import type { FlatList, ViewToken } from 'react-native';

import { anchorRow, shouldRestoreRow } from './grid-place-anchor';

/** Tries to bring the row back before the list is left where it is. */
const MAX_TRIES = 8;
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
 *   afresh whenever the look or the column count changes.
 * - When `scaleKey` changes, the row that was first on screen is brought back
 *   to the top. The new cards have heights the list has not measured, so a
 *   jump can land near the row rather than on it: the list's own report of
 *   the row now on screen is checked after each jump and the jump asked again
 *   (the cards near the row are measured by then), a few times at most. While
 *   this runs, the row to keep is not replaced.
 * - `onScrollToIndexFailed` answers true for a failure of its own jump (a row
 *   past the measured ones): it moves to the last measured row, so the next
 *   try reaches further. Any other failure is the caller's.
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
  const columnsRef = React.useRef(columns);
  const restoring = React.useRef<{ row: number; tries: number } | null>(null);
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
      if (seen.current === r.row || r.tries >= MAX_TRIES) {
        restoring.current = null;
        row.current = seen.current ?? r.row;
        return;
      }
      r.tries += 1;
      listRef.current?.scrollToIndex({ index: r.row, animated: false, viewPosition: 0 });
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
    const target = restoring.current?.row ?? row.current;
    if (!shouldRestoreRow(target)) return;
    if (timer.current) clearTimeout(timer.current);
    restoring.current = { row: target, tries: 0 };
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
      listRef.current?.scrollToIndex({
        index: Math.max(0, info.highestMeasuredFrameIndex),
        animated: false,
        viewPosition: 0,
      });
      return true;
    },
    [listRef],
  );

  return React.useMemo(
    () => ({ onViewableItemsChanged, viewabilityConfig, onScrollToIndexFailed }),
    [onViewableItemsChanged, viewabilityConfig, onScrollToIndexFailed],
  );
}
