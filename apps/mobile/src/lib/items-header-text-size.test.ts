import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * N79 (simulator walk 2026-12-10D, p17-n66-2/-3/-4): at the largest text size
 * (AX5) with more than 1,000 items, the Items header and the "Showing the
 * first 1,000 of 1,306 items." note filled the whole screen. Everything above
 * the list sat in a fixed block outside it, and the note is content (Body, no
 * cap under the Dynamic Type policy in components/ui/text.tsx), so at AX5 it
 * took every point left and the list got none.
 *
 * The fix follows B116 (New count): at the accessibility sizes
 * (`shouldStackRow`), the eyebrow, the title and the note scroll with the list
 * as its header, so the search field and Table/Grid stay pinned and the list
 * keeps its room. Nothing is capped and no words change. Below those sizes the
 * screen is unchanged. The Tour launcher stays pinned: a remount would reset a
 * tour that is open.
 *
 * apps/mobile has no component-test harness, so this is a source pin, like the
 * B116 tests (count-start-wiring.test.ts, count-counter-wiring.test.ts).
 */

const screen = readFileSync(
  path.resolve(__dirname, '../../app/(drawer)/(tabs)/inventory.tsx'),
  'utf8',
);
const NOTE = 'Showing the first ${loadedRowCount.toLocaleString()} of';

describe('Items at the accessibility text sizes (N79)', () => {
  it('decides it from the shared threshold, read once', () => {
    expect(screen).toContain('const headScrolls = stackRows;');
  });

  it('keeps the eyebrow, title and note out of the pinned block at those sizes', () => {
    expect(screen).toMatch(/\{lg \? null : headScrolls \? null : \(\s*<Eyebrow key=\{`eyebrow-\$\{scaleKey\}`\}>/);
    expect(screen).toMatch(/\{lg \? null : headScrolls \? null : \(\s*<Display key=\{`title-\$\{scaleKey\}`\} size=\{34\}/);
    expect(screen).toMatch(/\{truncated && !headScrolls \? \(\s*<TruncatedNote/);
  });

  it('puts them at the top of the list instead, so they scroll away', () => {
    expect(screen).toContain('ListHeaderComponent={headScrolls ? scrollingHead : listHeader}');
    const head = screen.slice(screen.indexOf('const scrollingHead = React.useMemo('));
    const block = head.slice(0, head.indexOf('\n  );\n') + 4);
    expect(block).toContain('<Eyebrow');
    expect(block).toContain('<Display');
    expect(block).toContain('{truncated ? <TruncatedNote');
  });

  it('says the note in the same words wherever it sits (one place)', () => {
    expect(screen.split(NOTE)).toHaveLength(2);
  });

  it('keeps the search field, Table/Grid and the Tour pinned', () => {
    const pinnedStart = screen.indexOf("<SafeAreaView edges={['top']}");
    const pinnedEnd = screen.indexOf('</SafeAreaView>', pinnedStart);
    const pinned = screen.slice(pinnedStart, pinnedEnd);
    expect(pinned).toContain('<MobileTour tour={inventoryTour} />');
    expect(pinned).toContain('placeholder="Search SKU, name, or scan…"');
    expect(pinned).toContain('<ListViewToggle mode={listView} onChange={onListViewChange} />');
  });
});
