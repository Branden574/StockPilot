import * as React from 'react';

import { itemsLoadingNow, subscribeItemsLoading } from './snapshot-paging';

/**
 * "Loading items: N so far": the one line a spinner screen adds while a paged
 * FULL pull is out (a first sync of a workspace with a great many items;
 * sync.ts continuePagedPull). N is the items this pull has stored so far,
 * written with the thousands separator as the app writes counts.
 */
export function itemsLoadingText(stored: number): string {
  return `Loading items: ${stored.toLocaleString('en-US')} so far`;
}

/** The line, or null when no paged full pull is out. */
export function useItemsLoadingLine(): string | null {
  const stored = React.useSyncExternalStore(subscribeItemsLoading, itemsLoadingNow, itemsLoadingNow);
  return stored === null ? null : itemsLoadingText(stored);
}
