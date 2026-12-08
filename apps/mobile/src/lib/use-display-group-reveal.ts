import * as React from 'react';

import { displayGroupHeaderIndex } from './inventory-grouping';
import { pageOfDisplayGroup } from './inventory-paging';

/** The two FlatList methods the reveal calls. */
interface ScrollableList {
  scrollToIndex: (params: { index: number; animated?: boolean; viewPosition?: number }) => void;
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
}

/**
 * After Group selected, turn the Items or Books list to the page that shows
 * the new group and scroll its header into view (docket B58, the web's B5).
 *
 * The lists re-read their memberships after a Save and kept the page and the
 * scroll they had, so the group's header could be on another page, or far
 * down this one, out of sight. `reveal(groupId)` is called with the group the
 * review saved, once the new memberships are set. The turn waits until the
 * list is on screen again (`focused`: the review, or the item screen that
 * opened it, sits over it until then) and is made once: a group that does not
 * form in this list (fewer than two of its records here, or another tab's
 * records) moves nothing. A header outside the rendered window (FlatList
 * measures rows as they draw) gets one jump to about where it is and one more
 * try, never a loop.
 */
export function useDisplayGroupReveal<T extends { display_group_id?: string | null }>(opts: {
  units: readonly (readonly T[])[];
  rows: readonly { kind: string; groupId?: string | null }[];
  page: number;
  groupsPerPage: number;
  onPageChange: (page: number) => void;
  listRef: React.RefObject<ScrollableList | null>;
  focused: boolean;
}): {
  reveal: (groupId: string) => void;
  onScrollToIndexFailed: (info: { index: number; averageItemLength: number }) => void;
} {
  const { units, rows, page, groupsPerPage, onPageChange, listRef, focused } = opts;
  // The group to turn to, until the list is on screen.
  const [pending, setPending] = React.useState<string | null>(null);
  // The header to scroll to, once its page's rows are the list's rows.
  const [scrollTo, setScrollTo] = React.useState<string | null>(null);
  const retried = React.useRef(false);

  React.useEffect(() => {
    if (!pending || !focused) return;
    const target = pageOfDisplayGroup(units, pending, groupsPerPage);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot hand-off: the reveal is consumed the first time the list is on screen with the new memberships, and the scroll below runs once on the rows that render
    setPending(null);
    if (target === null) return;
    if (target !== page) onPageChange(target);
    setScrollTo(pending);
  }, [pending, focused, units, groupsPerPage, page, onPageChange]);

  React.useEffect(() => {
    if (!scrollTo) return;
    const index = displayGroupHeaderIndex(rows, scrollTo);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot: the scroll is asked for once, on the first rows that hold the header's page
    setScrollTo(null);
    if (index < 0) return;
    retried.current = false;
    listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0 });
  }, [scrollTo, rows, listRef]);

  const reveal = React.useCallback((groupId: string) => setPending(groupId), []);

  const onScrollToIndexFailed = React.useCallback(
    (info: { index: number; averageItemLength: number }) => {
      if (retried.current) return;
      retried.current = true;
      listRef.current?.scrollToOffset({
        offset: info.averageItemLength * info.index,
        animated: false,
      });
      setTimeout(() => {
        listRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0 });
      }, 50);
    },
    [listRef],
  );

  return { reveal, onScrollToIndexFailed };
}
