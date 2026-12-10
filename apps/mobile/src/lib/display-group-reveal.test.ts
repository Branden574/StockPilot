import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { displayGroupHeaderIndex } from './inventory-grouping';
import { pageOfDisplayGroup } from './inventory-paging';

/**
 * B58, the web's B5 on the phone: after Group selected the Items and Books
 * lists re-read their memberships and stayed on the page and scroll they had,
 * so the new group's header could land on another page, or far down this one,
 * out of sight (app/group-selected.tsx told the lists only that something
 * changed; the lists set the memberships and nothing else). The review now
 * names the group it saved, and the list that shows it turns to its page and
 * scrolls its header into view when the list is on screen again. A group that
 * does not form in a list (fewer than two of its records there) moves nothing.
 */

const G = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

type Rec = { id: string; display_group_id?: string | null };
const rec = (id: string, group: string | null = null): Rec => ({ id, display_group_id: group });

describe('pageOfDisplayGroup', () => {
  it('answers the 1-based page whose units hold the group', () => {
    const units: Rec[][] = [
      [rec('a')],
      [rec('b')],
      [rec('c')],
      [rec('d', G), rec('e', G)],
      [rec('f')],
    ];
    expect(pageOfDisplayGroup(units, G, 2)).toBe(2);
    expect(pageOfDisplayGroup(units, G, 3)).toBe(2);
    expect(pageOfDisplayGroup(units, G, 4)).toBe(1);
    expect(pageOfDisplayGroup(units, G, 1)).toBe(4);
  });

  it('is null when the group does not form a unit: one record of it, none, or another group', () => {
    expect(pageOfDisplayGroup([[rec('a', G)], [rec('b')]], G, 50)).toBeNull();
    expect(pageOfDisplayGroup([[rec('a')], [rec('b')]], G, 50)).toBeNull();
    expect(pageOfDisplayGroup([[rec('a', OTHER), rec('b', OTHER)]], G, 50)).toBeNull();
    expect(pageOfDisplayGroup([], G, 50)).toBeNull();
  });

  it('treats a page size below one as one, as paginateGroups does', () => {
    expect(pageOfDisplayGroup([[rec('a')], [rec('d', G), rec('e', G)]], G, 0)).toBe(2);
  });
});

describe('displayGroupHeaderIndex', () => {
  it('finds the explicit group header, never a size-run header that carries a product group id', () => {
    const rows = [
      { kind: 'header', groupId: G },
      { kind: 'row' },
      { kind: 'sku-header' },
      { kind: 'explicit-header', groupId: OTHER },
      { kind: 'explicit-header', groupId: G },
    ];
    expect(displayGroupHeaderIndex(rows, G)).toBe(4);
    expect(displayGroupHeaderIndex(rows.slice(0, 4), G)).toBe(-1);
  });
});

const MOBILE_ROOT = path.resolve(__dirname, '../..');
/** Source with comments stripped, so a comment cannot satisfy a pin. */
const code = (rel: string) =>
  readFileSync(path.join(MOBILE_ROOT, rel), 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('wiring', () => {
  it('the review names the group it saved', () => {
    expect(code('app/group-selected.tsx')).toContain(
      "if (o.outcome === 'applied') notifyDisplayGroupsChanged(o.group?.id ?? null);",
    );
  });

  it('the reveal turns the page and scrolls the header into view, only while the list is on screen', () => {
    const hook = code('src/lib/use-display-group-reveal.ts');
    expect(hook).toMatch(
      /if \(!pending \|\| !focused\) return;[\s\S]*?const target = pageOfDisplayGroup\(units, pending, groupsPerPage\);/,
    );
    expect(hook).toMatch(/if \(target !== page\) onPageChange\(target\);/);
    expect(hook).toMatch(/const index = displayGroupHeaderIndex\(rows, scrollTo\);/);
    expect(hook).toMatch(
      /listRef\.current\?\.scrollToIndex\(\{ index, animated: true, viewPosition: 0 \}\);/,
    );
    // A header outside the rendered window: one jump near it, then one more
    // try, never a loop.
    expect(hook).toMatch(/if \(retried\.current\) return;\s*retried\.current = true;/);
  });

  it.each([
    ['Items', 'app/(drawer)/(tabs)/inventory.tsx'],
    ['Books', 'app/(drawer)/(tabs)/books.tsx'],
  ])('the %s list reveals the group the review names', (_name, file) => {
    const src = code(file);
    expect(src).toMatch(
      /onDisplayGroupsChanged\(\(revealId\) => \{\s*void readDisplayGroups\(supabase as never, orgId\)\.then\(\(next\) => \{\s*if \(!live\) return;\s*setDisplayGroups\(next\);\s*if \(revealId\) revealGroup\(revealId\);/,
    );
    expect(src).toMatch(
      /const \{ reveal: revealGroup, onScrollToIndexFailed: onRevealScrollFailed \} =\s*useDisplayGroupReveal\(\{\s*units,\s*rows: groupedRows,\s*page: pageView\.page,\s*groupsPerPage: GROUPS_PER_PAGE,\s*onPageChange,\s*listRef,\s*focused: isFocused,\s*\}\);/,
    );
    // N66: through the Grid's own handler first (grid-keeps-place.test.ts pins that it hands on).
    expect(src).toContain('onScrollToIndexFailed={onGridScrollFailed}');
    expect(src).toContain(
      'if (!keepGridPlace.onScrollToIndexFailed(info)) onRevealScrollFailed(info);',
    );
  });
});
