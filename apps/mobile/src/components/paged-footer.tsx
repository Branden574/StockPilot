import * as React from 'react';
import { View } from 'react-native';

import { Button } from '@/components/ui/button';
import { Body, Mono } from '@/components/ui/text';
import {
  PAGED_SENTENCES,
  pagedShowingLine,
  walkShownState,
  type PagedWalk,
} from '@/lib/inventory-paged-read';
import { TYPE_CEILING, capTo } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

/**
 * Under a list that is read in pages (a list past 1,000 rows): "Showing N of M", the Load more button, and the
 * plain sentences for a page that did not load, a list that changed while it was read, and a long list whose
 * groups are drawn from the rows loaded so far. No page numbers: the rows loaded stay in one scrolling list.
 */
export function PagedFooter({
  shown,
  walk: walkAsRead,
  searchCut,
  onLoadMore,
  onStartAgain,
}: {
  /** Items (rows) the list holds now. */
  shown: number;
  walk: PagedWalk;
  /** An Items search had more words than the paged read takes. */
  searchCut: boolean;
  onLoadMore: () => void;
  onStartAgain: () => void;
}) {
  const { c } = useTheme();
  // the one rule: a walk that ends with fewer rows shown than its total asks to start again
  const walk = walkShownState(walkAsRead, shown);
  return (
    <View style={{ paddingVertical: 18, alignItems: 'center', gap: 12 }}>
      <Mono
        size={10.5}
        tracking={0.12}
        upper
        color={c.ink3}
        maxFontSizeMultiplier={capTo(10.5, TYPE_CEILING.chrome)}
      >
        {pagedShowingLine(shown, walk.total)}
      </Mono>
      {walk.mode === 'plain' && walk.next !== null ? (
        <Body muted size={11.5} style={{ textAlign: 'center' }}>
          {PAGED_SENTENCES.plainNote}
        </Body>
      ) : null}
      {searchCut ? (
        <Body muted size={11.5} style={{ textAlign: 'center' }}>
          {PAGED_SENTENCES.searchCut}
        </Body>
      ) : null}
      {walk.more === 'again' ? (
        <>
          <Body size={11.5} color={c.warnText} style={{ textAlign: 'center' }}>
            {PAGED_SENTENCES.changed}
          </Body>
          <Button variant="outline" onPress={onStartAgain} wrap>
            {PAGED_SENTENCES.startAgain}
          </Button>
        </>
      ) : walk.next !== null ? (
        <>
          {walk.more === 'failed' ? (
            <Body size={11.5} color={c.warnText} style={{ textAlign: 'center' }}>
              {PAGED_SENTENCES.failed}
            </Body>
          ) : null}
          <Button
            variant="outline"
            onPress={onLoadMore}
            disabled={walk.more === 'loading'}
            accessibilityLabel={
              walk.more === 'failed' ? PAGED_SENTENCES.retry : PAGED_SENTENCES.loadMore
            }
          >
            {walk.more === 'failed' ? PAGED_SENTENCES.retry : PAGED_SENTENCES.loadMore}
          </Button>
        </>
      ) : null}
    </View>
  );
}

/** Under the "Showing the first 1,000 ..." note when the pages past those rows did not load (F11-7). */
export function PagedRestNote() {
  return (
    <Body muted size={11.5} style={{ marginTop: 4 }}>
      {PAGED_SENTENCES.firstPageFailed}
    </Body>
  );
}
