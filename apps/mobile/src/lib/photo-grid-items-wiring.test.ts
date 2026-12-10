import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * F13: the Items and Books tabs offer Table / Grid. Read as source, the way
 * the other list wiring tests are: the grid is a second look at the SAME page
 * of rows, so the list's performance shape must stay and the grid must reuse
 * the list's thumbnails, selection and group handlers.
 */
const ROOT = path.resolve(__dirname, '../..');
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');

describe('Items tab', () => {
  const file = 'app/(drawer)/(tabs)/inventory.tsx';
  const tab = 'items';
  const src = read(file);

  it('offers the toggle and remembers the choice for this tab only', () => {
    expect(src).toContain('<ListViewToggle');
    expect(src).toContain(`loadListView(AsyncStorage, '${tab}')`);
    expect(src).toContain(`saveListView(AsyncStorage, '${tab}'`);
  });

  it('lays the grid out with numColumns from the window, re-keyed so a column change remounts', () => {
    expect(src).toContain('numColumns={gridMode ? gridColumns : 1}');
    // N66 (walk D): the Grid's list is new at each text size too.
    expect(src).toMatch(
      /key=\{`list-\$\{gridMode \? `grid-\$\{gridColumns\}-\$\{scaleKey\}` : 'list'\}`\}/,
    );
    expect(src).toContain('gridColumnsFor(');
  });

  it('keeps the FlatList tuning and the 50-a-page pager (do not regress)', () => {
    expect(src).toContain('initialNumToRender={12}');
    expect(src).toContain('maxToRenderPerBatch={8}');
    expect(src).toContain('windowSize={9}');
    expect(src).toContain("removeClippedSubviews={Platform.OS === 'android'}");
    expect(src).toContain('keyboardShouldPersistTaps="handled"');
    expect(src).toContain('<Paginator');
    expect(src).not.toContain('FlashList');
  });

  it('draws the grid from the same rows and the same stored thumbnails, never a transform', () => {
    expect(src).toContain('<PhotoGridCell');
    expect(src).toContain('signListThumbnails');
    expect(src).not.toMatch(/transform:\s*\{/);
  });

  it('passes stable callbacks to the cells, not new closures per cell', () => {
    // The cell builds its own handler from the id, as the row does.
    expect(src).not.toMatch(/<PhotoGridCell[^>]*onPress=\{\(\) =>/);
  });
});
