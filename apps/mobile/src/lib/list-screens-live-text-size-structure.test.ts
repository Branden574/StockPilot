import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { printClassic } from './__fixtures__/classic-projection';
import {
  attrText,
  parseTsx,
  readSource,
  tagOf,
  walkJsx,
  type JsxNode,
} from './__fixtures__/jsx-touch-audit';

/**
 * THE PHONE'S LIST SCREENS MEASURE THEIR TEXT AGAIN AT A NEW TEXT SIZE.
 *
 * After a live text-size change (Settings or Control Center while a screen is
 * open) React Native keeps the old measurement of a Text whose props did not
 * change, while drawing it at the new size, so names, lines and button labels
 * clipped until the screen was opened again (docket B10; the open cycle count
 * in #723). The proven fix is a remount keyed on the text size
 * (fontScaleKey, dynamic-type-layout.test.ts), which measures afresh.
 *
 * On these screens the remount covers the head, the controls and notes, the
 * list's header, empty states, rows and footer, and any pinned bar, never
 * the scroller itself (a FlatList or ScrollView keyed on the size would go
 * back to the top). So the list keeps its place, and every search box, filter,
 * page and selection is the screen's own state, read back on the remount.
 *
 * These read the source (the phone suite has no renderer): what is keyed, in
 * order; that Classic keys the same elements (the newer look adds only its own
 * pieces); that the scroller, the tours, the one-time new-look card, the
 * return open beside the list and the sheets are not remounted; and that every
 * text box a remount rebuilds is controlled by the screen's state, so its
 * words survive.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const at = (file: string) => path.join(MOBILE_ROOT, file);

type Screen = {
  file: string;
  /** Every element keyed on the text size, in source order: `Tag key`. */
  keyed: readonly string[];
  /** The newer look's own keyed pieces (folded away in Classic). */
  glassOnly?: readonly string[];
  /** The row callback is memoised, so the key must be among its deps. */
  memoisedRows?: boolean;
};

const k = (tag: string, name: string) => `${tag} \`${name}-\${scaleKey}\``;

const SCREENS: readonly Screen[] = [
  {
    file: 'app/(drawer)/(tabs)/cycle-counts.tsx',
    keyed: [
      k('View', 'header'),
      k('View', 'empty'),
      k('View', 'empty'),
      k('View', 'empty'),
      k('View', 'footer'),
      k('View', 'head'),
      k('CountCard', 'row'),
    ],
  },
  {
    file: 'app/(drawer)/(tabs)/inventory.tsx',
    keyed: [
      k('GroupHeaderRow', 'row'),
      k('SkuGroupHeaderRow', 'row'),
      k('SkuGroupHeaderRow', 'row'),
      k('ItemRow', 'row'),
      k('TourRowAnchor', 'row'),
      k('Display', 'title'),
      k('Eyebrow', 'eyebrow'),
      k('Display', 'title'),
      k('View', 'search'),
      k('View', 'empty'),
      k('SampleItemRow', 'empty'),
      k('View', 'empty'),
      k('Paginator', 'pager'),
      k('CountSelectBar', 'select-bar'),
    ],
    // The newer look's title sits in the nav.
    glassOnly: [k('Display', 'title')],
    memoisedRows: true,
  },
  {
    file: 'app/(drawer)/(tabs)/receive.tsx',
    keyed: [
      k('View', 'head'),
      k('View', 'scan'),
      k('View', 'section'),
      k('View', 'reload'),
      k('View', 'empty'),
      k('View', 'empty'),
      k('POCard', 'row'),
    ],
  },
  {
    file: 'app/(drawer)/(tabs)/index.tsx',
    keyed: [
      k('GlassSyncCapsule', 'sync'),
      k('Eyebrow', 'date'),
      k('Display', 'greeting'),
      k('GlassHomeSubline', 'subline'),
      k('Mono', 'subline'),
      k('React.Fragment', 'content'),
    ],
    glassOnly: [k('GlassSyncCapsule', 'sync'), k('GlassHomeSubline', 'subline')],
  },
  {
    file: 'app/(drawer)/exceptions.tsx',
    keyed: [
      k('View', 'actions'),
      k('View', 'head'),
      k('View', 'tabs'),
      k('View', 'error'),
      k('View', 'header'),
      k('View', 'empty'),
      k('GroupHeader', 'row'),
      k('OccurrenceRow', 'row'),
      k('SafeAreaView', 'select-bar'),
    ],
  },
  {
    file: 'app/(drawer)/maintenance.tsx',
    keyed: [
      k('Pressable', 'new'),
      k('View', 'head'),
      k('View', 'off'),
      k('View', 'toolbar'),
      k('View', 'error'),
      k('Body', 'header'),
      k('View', 'empty'),
      k('MaintenanceRow', 'row'),
    ],
  },
  {
    file: 'app/(drawer)/returns.tsx',
    keyed: [
      k('View', 'head'),
      k('View', 'off'),
      k('View', 'toolbar'),
      k('View', 'failed'),
      k('View', 'reload'),
      k('View', 'empty'),
      k('ReturnRow', 'row'),
      k('View', 'choose'),
    ],
  },
  {
    file: 'app/(drawer)/staging.tsx',
    keyed: [
      k('View', 'head'),
      k('View', 'header'),
      k('View', 'empty'),
      k('View', 'empty'),
      k('StagingCard', 'row'),
    ],
  },
  {
    file: 'app/order/manage-items.tsx',
    keyed: [
      k('ManageRow', 'row'),
      k('View', 'header'),
      k('View', 'footer'),
      k('View', 'empty'),
      k('View', 'bar'),
    ],
    memoisedRows: true,
  },
  {
    file: 'app/reports/book-order-totals/index.tsx',
    keyed: [
      k('View', 'pad'),
      k('View', 'header'),
      k('Card', 'empty'),
      k('Card', 'empty'),
      k('View', 'footer'),
      k('View', 'head'),
      k('BookRow', 'row'),
    ],
  },
];

/** Left mounted on purpose: a remount would reset them, read again or re-announce. */
const KEPT_MOUNTED = new Set([
  'MobileTour',
  'AppearanceIntroNotice',
  'ReturnWorkbenchView',
  'MoveStockModal',
  'ItemHistorySheet',
  'ExceptionRecountSheet',
  'FilterSheet',
  'StorefrontSheet',
  'PhotoViewer',
  'BookOrderCharterSheet',
  'BookOrderDatesSheet',
  'BookOrderFiltersSheet',
  'BookOrderExportSheet',
]);
const SCROLLERS = new Set(['FlatList', 'ScrollView']);
const TEXT_BOXES = new Set(['TextInput', 'Field']);

const isScaleKeyed = (el: JsxNode, sf: ts.SourceFile) =>
  (attrText(el, 'key', sf) ?? '').includes('scaleKey');

function keyedIn(source: string, file: string): string[] {
  const sf = parseTsx(source, file);
  const out: string[] = [];
  walkJsx(sf, (el) => {
    if (isScaleKeyed(el, sf)) out.push(`${tagOf(el, sf)} ${attrText(el, 'key', sf)}`);
  });
  return out;
}

describe.each(SCREENS)('$file lays its text out again at a new text size', (screen) => {
  const source = readSource(at(screen.file));
  const flat = source.replace(/\s+/g, ' ');
  const sf = parseTsx(source, screen.file);

  it('reads the live text size and turns it into a key', () => {
    expect(source).toMatch(/import \{[^}]*\buseWindowDimensions\b[^}]*\} from 'react-native';/);
    expect(source).toMatch(
      /import \{[^}]*\bfontScaleKey\b[^}]*\} from '@\/lib\/dynamic-type-layout';/,
    );
    expect(flat).toMatch(
      /const \{ (?:[a-z]+: )?(?:[a-zA-Z]+, )*fontScale \} = useWindowDimensions\(\);/,
    );
    expect(flat).toContain('const scaleKey = fontScaleKey(fontScale);');
  });

  // Mutations caught: a key dropped, moved to another element, or renamed.
  it('keys exactly the head, controls, notes, list parts and bars on it', () => {
    expect(keyedIn(source, screen.file)).toEqual(screen.keyed);
  });

  it('Classic keys the same elements; the newer look adds only its own pieces', () => {
    const classic = keyedIn(printClassic(source, screen.file), screen.file);
    const expected = [...screen.keyed];
    for (const own of screen.glassOnly ?? []) expected.splice(expected.indexOf(own), 1);
    expect(classic).toEqual(expected);
  });

  it('never the scroller, so the list keeps its place', () => {
    const scrollers: JsxNode[] = [];
    walkJsx(sf, (el, ancestors) => {
      if (!SCROLLERS.has(tagOf(el, sf))) return;
      scrollers.push(el);
      expect(isScaleKeyed(el, sf)).toBe(false);
      expect(ancestors.some((a) => isScaleKeyed(a, sf))).toBe(false);
    });
    expect(scrollers.length).toBeGreaterThan(0);
  });

  it('leaves the tours, the new-look card, the open return and the sheets mounted', () => {
    walkJsx(sf, (el, ancestors) => {
      if (!KEPT_MOUNTED.has(tagOf(el, sf))) return;
      expect(isScaleKeyed(el, sf), tagOf(el, sf)).toBe(false);
      expect(
        ancestors.some((a) => isScaleKeyed(a, sf)),
        tagOf(el, sf),
      ).toBe(false);
    });
  });

  it('every text box a remount rebuilds holds the screen state, so typed words survive', () => {
    walkJsx(sf, (el, ancestors) => {
      if (!TEXT_BOXES.has(tagOf(el, sf))) return;
      if (!ancestors.some((a) => isScaleKeyed(a, sf))) return;
      expect(attrText(el, 'value', sf), tagOf(el, sf)).toMatch(/^[a-zA-Z]+$/);
      expect(attrText(el, 'onChangeText', sf), tagOf(el, sf)).toMatch(/^set[A-Z][a-zA-Z]*$/);
    });
  });

  if (screen.memoisedRows) {
    it('the memoised row callback changes with the key, so its rows remount', () => {
      const deps = flat.match(/const renderItem = React\.useCallback\(.*?\[([^\]]*)\],? \);/);
      expect(deps).not.toBeNull();
      expect(deps![1]!.split(',').map((d) => d.trim())).toContain('scaleKey');
    });
  }
});

describe('a list empty state is never a keyed Fragment', () => {
  // VirtualizedList clones the empty element with onLayout and style; a
  // Fragment cannot take them, so each empty branch keys its own root.
  it.each(SCREENS.map((s) => s.file))('%s', (file) => {
    const sf = parseTsx(readSource(at(file)), file);
    walkJsx(sf, (el) => {
      if (tagOf(el, sf) !== 'React.Fragment' || !isScaleKeyed(el, sf)) return;
      let p: ts.Node | undefined = el.parent;
      while (p && !ts.isJsxAttribute(p) && !ts.isVariableDeclaration(p)) p = p.parent;
      if (p && ts.isJsxAttribute(p)) expect(p.name.getText(sf)).not.toBe('ListEmptyComponent');
      if (p && ts.isVariableDeclaration(p)) expect(p.name.getText(sf)).not.toBe('empty');
    });
  });
});
