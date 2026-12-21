import * as React from 'react';

import { PagedWalkController, type PagedPage, type PagedWalk } from './inventory-paged-read';

/**
 * The walk of a long Items or Books list (F11-7), for a screen. A screen reads the first page itself (inside its
 * own load, which also decides the list is long), then `begin`s a walk with the reader of the NEXT pages (it
 * holds the filters, the sort and the organization the walk started with) and `clear`s it when a load's answer
 * is the whole list. `loadMore` reads the page at the walk's cursor and hands its rows to `onRows`; a page that
 * arrives after the walk ended is dropped (PagedWalkController, tested in inventory-paged-read.test.ts).
 * `startAgain` asks the screen to read its list again from its first page.
 */
export function usePagedList<Row extends { id: string }>(opts: {
  /** The rows of an arriving page, in order. The screen puts them under the rows it shows. */
  onRows: (rows: Row[]) => void;
  /** "Start again from the top": the screen reads its list again from its first page. */
  onRestart: () => void;
}): {
  walk: PagedWalk | null;
  begin: (walk: PagedWalk, readPage: (cursor: string) => Promise<PagedPage<Row>>) => void;
  clear: () => void;
  loadMore: () => void;
  startAgain: () => void;
} {
  const [walk, setWalk] = React.useState<PagedWalk | null>(null);
  const [controller] = React.useState(() => new PagedWalkController<Row>());
  // The latest handlers, set after every render (not read while rendering).
  React.useEffect(() => {
    controller.setSink({ onWalk: setWalk, onRows: opts.onRows });
  }, [controller, opts.onRows]);
  const onRestartLatest = React.useRef(opts.onRestart);
  React.useEffect(() => {
    onRestartLatest.current = opts.onRestart;
  });
  const begin = React.useCallback(
    (w: PagedWalk, readPage: (cursor: string) => Promise<PagedPage<Row>>) =>
      controller.begin(w, readPage),
    [controller],
  );
  const clear = React.useCallback(() => controller.clear(), [controller]);
  const loadMore = React.useCallback(() => void controller.loadMore(), [controller]);
  const startAgain = React.useCallback(() => onRestartLatest.current(), []);
  return { walk, begin, clear, loadMore, startAgain };
}
