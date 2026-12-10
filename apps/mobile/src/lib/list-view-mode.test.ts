import { describe, expect, it } from 'vitest';

import {
  LIST_VIEW_LABELS,
  gridCellWidth,
  gridColumnsFor,
  gridThumbSize,
  groupCellAccessibilityLabel,
  recordCellAccessibilityLabel,
  listViewKey,
  loadListView,
  parseListView,
  saveListView,
  type ListViewStorage,
} from './list-view-mode';

function fakeStorage(seed: Record<string, string> = {}): ListViewStorage & {
  data: Record<string, string>;
} {
  const data = { ...seed };
  return {
    data,
    getItem: async (k) => (k in data ? data[k] : null),
    setItem: async (k, v) => {
      data[k] = v;
    },
  };
}

describe("the labels (F13.1: the web's own words)", () => {
  it('says Table and Grid', () => {
    expect(LIST_VIEW_LABELS).toEqual({ list: 'Table', grid: 'Grid' });
  });
});

describe('the remembered choice (F13.2: per tab, per device, list by default)', () => {
  it('has its own key for each tab', () => {
    expect(listViewKey('items')).not.toBe(listViewKey('books'));
    expect(listViewKey('items')).toContain('items');
    expect(listViewKey('books')).toContain('books');
  });

  it('is the list unless the stored value is exactly "grid"', () => {
    expect(parseListView(null)).toBe('list');
    expect(parseListView(undefined)).toBe('list');
    expect(parseListView('')).toBe('list');
    expect(parseListView('Grid')).toBe('list');
    expect(parseListView('table')).toBe('list');
    expect(parseListView('grid')).toBe('grid');
  });

  it('starts as the list on a new device', async () => {
    expect(await loadListView(fakeStorage(), 'items')).toBe('list');
  });

  it("keeps each tab's choice apart", async () => {
    const s = fakeStorage();
    await saveListView(s, 'items', 'grid');
    expect(await loadListView(s, 'items')).toBe('grid');
    expect(await loadListView(s, 'books')).toBe('list');
    await saveListView(s, 'items', 'list');
    expect(await loadListView(s, 'items')).toBe('list');
  });

  it('falls back to the list when storage fails, and never throws on save', async () => {
    const broken: ListViewStorage = {
      getItem: async () => {
        throw new Error('read failed');
      },
      setItem: async () => {
        throw new Error('write failed');
      },
    };
    expect(await loadListView(broken, 'items')).toBe('list');
    await expect(saveListView(broken, 'items', 'grid')).resolves.toBeUndefined();
  });
});

describe('the columns (F13.3: 2 iPhone, 3 iPad mini, 4 larger iPads)', () => {
  it('is 2 on every iPhone, in either direction', () => {
    expect(gridColumnsFor(375, 667)).toBe(2);
    expect(gridColumnsFor(430, 932)).toBe(2);
    expect(gridColumnsFor(932, 430)).toBe(2);
  });
  it('is 3 on an iPad mini, in either direction', () => {
    expect(gridColumnsFor(744, 1133)).toBe(3);
    expect(gridColumnsFor(1133, 744)).toBe(3);
  });
  // N93: two-column cards are too narrow for words at the accessibility text
  // sizes ("Unplac/ed", "Wareho/use"), so the Grid takes one full-width column.
  it('is 1 at the accessibility text sizes, on every device', () => {
    expect(gridColumnsFor(393, 852, 1.643)).toBe(1);
    expect(gridColumnsFor(393, 852, 3.1)).toBe(1);
    expect(gridColumnsFor(375, 667, 2.4)).toBe(1);
    expect(gridColumnsFor(744, 1133, 2.4)).toBe(1);
    expect(gridColumnsFor(1024, 1366, 3.1)).toBe(1);
  });
  it('is unchanged at default and ordinary Larger Text sizes', () => {
    expect(gridColumnsFor(393, 852, 1)).toBe(2);
    expect(gridColumnsFor(393, 852, 1.35)).toBe(2);
    expect(gridColumnsFor(393, 852, 1.4)).toBe(2);
    expect(gridColumnsFor(744, 1133, 1.35)).toBe(3);
    expect(gridColumnsFor(820, 1180, 1)).toBe(4);
  });
  it('keeps the old answer for a missing or invalid scale', () => {
    expect(gridColumnsFor(393, 852, undefined)).toBe(2);
    expect(gridColumnsFor(393, 852, Number.NaN)).toBe(2);
    expect(gridColumnsFor(393, 852, 0)).toBe(2);
  });
  it('is 4 on the larger iPads', () => {
    expect(gridColumnsFor(820, 1180)).toBe(4);
    expect(gridColumnsFor(1024, 1366)).toBe(4);
    expect(gridColumnsFor(1366, 1024)).toBe(4);
  });
});

describe('the cell width', () => {
  it('fills the row exactly: columns of cells and the gaps between them', () => {
    const w = gridCellWidth({ windowWidth: 390, columns: 2, sidePadding: 20, gap: 10 });
    expect(w * 2 + 10).toBeLessThanOrEqual(390 - 40);
    expect(w * 2 + 10).toBeGreaterThan(390 - 40 - 2);
  });
  it('never goes below one point', () => {
    expect(
      gridCellWidth({ windowWidth: 10, columns: 4, sidePadding: 20, gap: 10 }),
    ).toBeGreaterThanOrEqual(1);
  });
});

describe("a group card's spoken name (the list header's own wording)", () => {
  it('says Expand or Collapse, the name and the count', () => {
    expect(groupCellAccessibilityLabel({ expanded: false, name: 'Tee', subtitle: '3 sizes' })).toBe(
      'Expand Tee, 3 sizes',
    );
    expect(groupCellAccessibilityLabel({ expanded: true, name: 'Tee', subtitle: '3 sizes' })).toBe(
      'Collapse Tee, 3 sizes',
    );
  });
  it('adds the shown-at-least words for a partial total, as the list header does', () => {
    expect(
      groupCellAccessibilityLabel({
        expanded: false,
        name: 'Tee',
        subtitle: '3 placements',
        partialTotal: 12,
      }),
    ).toBe('Expand Tee, 3 placements shown, at least 12 on hand');
  });
});

describe('N57: the Grid cards say where the stock sits', () => {
  it('a grouped card reads its racks after its count words', () => {
    expect(
      groupCellAccessibilityLabel({
        expanded: false,
        name: 'Tee',
        subtitle: '2 placements',
        places: 'Racks A3, B1 +2',
      }),
    ).toBe('Expand Tee, 2 placements, Racks A3, B1 +2');
  });
  it('a record card reads its name, its line, its place and site, then the count and status', () => {
    expect(
      recordCellAccessibilityLabel({
        name: 'Field Guide',
        sub: 'A. Writer',
        place: 'Rack A3',
        site: 'North Warehouse',
        quantity: 12,
        status: 'OK',
      }),
    ).toBe('Field Guide, A. Writer, Rack A3, North Warehouse, 12 on hand, OK');
  });
  it('leaves out what a card does not show', () => {
    expect(
      recordCellAccessibilityLabel({
        name: 'Field Guide',
        sub: null,
        place: null,
        site: null,
        quantity: 0,
        status: 'OUT',
      }),
    ).toBe('Field Guide, 0 on hand, OUT');
  });
});

describe('the photo inside a card (N93)', () => {
  it('is as wide as the card room at ordinary sizes, on every device', () => {
    expect(gridThumbSize({ room: 150, stacked: false })).toBe(150);
    expect(gridThumbSize({ room: 236, stacked: false })).toBe(236);
  });
  it('stops at 160 points in the one-column Grid', () => {
    expect(gridThumbSize({ room: 350, stacked: true })).toBe(160);
    expect(gridThumbSize({ room: 120, stacked: true })).toBe(120);
  });
});
