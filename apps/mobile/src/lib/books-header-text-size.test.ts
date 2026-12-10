import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N83 (the Books twin of N79): with more than 1,000 placements the Books tab
 * shows "Showing the first 1,000 of N placements..." in the fixed block above
 * the list. At the accessibility text sizes that note (content, uncapped under
 * the Dynamic Type policy) plus the eyebrow and the 34 pt title took the whole
 * screen and the list got no room.
 *
 * Same fix as Items (items-header-text-size.test.ts): at the accessibility
 * sizes (`shouldStackRow`) the eyebrow, the title and the note are the list's
 * own header and scroll away. Search, Table/Grid and the filter pill stay
 * pinned. Nothing is capped, no words change, and below those sizes the screen
 * is unchanged. N66's Grid key (text size) and keeps-place retries stay.
 */

const screen = readFileSync(
  path.resolve(__dirname, '../../app/(drawer)/(tabs)/books.tsx'),
  'utf8',
);
const NOTE = 'Showing the first ${loadedRowCount.toLocaleString()} of';

describe('Books at the accessibility text sizes (N83)', () => {
  it('decides it from the shared threshold, read once', () => {
    expect(screen).toContain('const headScrolls = stackRows;');
  });

  it('keeps the head and the note out of the pinned block at those sizes', () => {
    expect(screen).toMatch(/\{headScrolls \? null : \(\s*<View style=\{lg \? GLASS_LOOKUP\.head : styles\.head\}>/);
    expect(screen).toMatch(/\{truncated && !headScrolls \? \(\s*<TruncatedNote/);
  });

  it('puts the eyebrow, title and note at the top of the list instead', () => {
    expect(screen).toContain('ListHeaderComponent={headScrolls ? scrollingHead : undefined}');
    const from = screen.slice(screen.indexOf('const scrollingHead = React.useMemo('));
    const block = from.slice(0, from.indexOf('\n  );\n') + 4);
    expect(block).toContain('<Eyebrow');
    expect(block).toContain('<Display');
    expect(block).toContain('{truncated ? <TruncatedNote');
  });

  it('says the note in the same words wherever it sits (one place)', () => {
    expect(screen.split(NOTE)).toHaveLength(2);
  });

  it('keeps the search field and Table/Grid pinned', () => {
    const start = screen.indexOf("<SafeAreaView edges={['top']}");
    const pinned = screen.slice(start, screen.indexOf('</SafeAreaView>', start));
    expect(pinned).toContain('<ListViewToggle mode={listView} onChange={onListViewChange} />');
    expect(pinned).toContain('key={`search-${scaleKey}`}');
  });

  it('keeps N66: the Grid list key carries the text size, and keeps-place stays wired', () => {
    expect(screen).toContain('key={`list-${gridMode ? `grid-${gridColumns}-${scaleKey}` : \'list\'}`}');
    expect(screen).toContain('onScrollToIndexFailed={onGridScrollFailed}');
    expect(screen).toContain('keepGridPlace.onViewableItemsChanged');
  });
});
