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

describe('the shared cell', () => {
  const src = read('src/components/photo-grid-cell.tsx');
  it('is memoised, a 44 point target, and reads selection per cell like a row', () => {
    expect(src).toContain('React.memo');
    expect(src).toContain('useIsPicked');
    expect(src).toContain('CheckboxMark');
    expect(src).toContain("accessibilityRole={selectMode ? 'checkbox' : 'button'}");
    expect(src).toContain('accessibilityState={selectMode ? { checked: picked } : undefined}');
    expect(src).toMatch(/minHeight:\s*44|MIN_TARGET/);
  });
  it('lets a group card expand and never take a pick', () => {
    expect(src).toContain('groupCellAccessibilityLabel');
    expect(src).toContain('onToggleGroup');
  });
});

describe('the toggle', () => {
  const src = read('src/components/list-view-toggle.tsx');
  it('says Table and Grid from the shared words and is a pair of 44 point buttons', () => {
    expect(src).toContain('LIST_VIEW_LABELS');
    expect(src).toContain("accessibilityRole=\"button\"");
    expect(src).toContain('accessibilityState');
    expect(src).toMatch(/minHeight:\s*44|MIN_TARGET/);
  });
});
