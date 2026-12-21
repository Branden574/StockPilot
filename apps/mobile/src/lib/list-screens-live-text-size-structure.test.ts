import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { printClassic } from './__fixtures__/classic-projection';
import {
  attr,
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
/**
 * The Grid's list on Items and Books (N66, simulator walk D): a new list at
 * each text size, so its jump back to the same cards measures only cards of
 * the new size. The Table's list is never keyed and keeps its place.
 */
const GRID_LIST_KEY = "`list-${gridMode ? `grid-${gridColumns}-${scaleKey}` : 'list'}`";
const GRID_LIST = `FlatList ${GRID_LIST_KEY}`;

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
      // N79: the list's own header at the accessibility text sizes.
      k('Eyebrow', 'eyebrow'),
      k('Display', 'title'),
      k('Display', 'title'),
      k('Eyebrow', 'eyebrow'),
      k('Display', 'title'),
      k('View', 'search'),
      GRID_LIST,
      // In no workspace at all, then did not load.
      k('View', 'empty'),
      k('View', 'empty'),
      k('SampleItemRow', 'empty'),
      k('View', 'empty'),
      // F11-7: a list read in pages ends in Load more instead of the numbered pager.
      k('PagedFooter', 'pager'),
      k('Paginator', 'pager'),
    ],
    // The newer look's title sits in the nav.
    glassOnly: [k('Display', 'title')],
    memoisedRows: true,
  },
  {
    file: 'app/(drawer)/(tabs)/books.tsx',
    keyed: [
      k('BookGroupHeaderCard', 'row'),
      k('BookGroupHeaderCard', 'row'),
      k('BookCard', 'row'),
      // N83: the list's own header at the accessibility text sizes.
      k('Eyebrow', 'eyebrow'),
      k('Display', 'title'),
      k('Eyebrow', 'eyebrow'),
      k('Display', 'title'),
      k('View', 'search'),
      GRID_LIST,
      k('View', 'empty'),
      k('View', 'empty'),
      k('View', 'empty'),
      // F11-7: a list read in pages ends in Load more instead of the numbered pager.
      k('PagedFooter', 'pager'),
      k('Paginator', 'pager'),
    ],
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
      // Its profile comes from useProfile's cache, so a remount reads nothing.
      k('Avatar', 'avatar'),
      k('GlassSyncCapsule', 'sync'),
      k('Eyebrow', 'date'),
      k('Display', 'greeting'),
      k('GlassHomeSubline', 'subline'),
      k('Mono', 'subline'),
      // In no workspace at all: one line in place of the content.
      k('View', 'none'),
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
      k('View', 'more'),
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

/**
 * Left mounted on purpose: a remount would reset them, read again or
 * re-announce. The select bar and the workspace chip read the workspace
 * through useWorkspace, whose mount effect starts a whole workspace load
 * (organization_members, user_profiles, warehouses): keyed, every size change
 * read all three again (walk G).
 */
const KEPT_MOUNTED = new Set([
  'MobileTour',
  'CountSelectBar',
  'WorkspaceHeaderChip',
  'WorkspaceSwitcherSheet',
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
      // Only the Grid's list, and only in the Grid (N66); the Table keeps its place.
      expect(isScaleKeyed(el, sf) && attrText(el, 'key', sf) !== GRID_LIST_KEY).toBe(false);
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

describe('the Books row callback changes with the text size key, so its rows remount', () => {
  it('scaleKey is among the dependencies of renderBookItem', () => {
    const file = 'app/(drawer)/(tabs)/books.tsx';
    const flat = readSource(at(file)).replace(/\s+/g, ' ');
    const deps = flat.match(/const renderBookItem = React\.useCallback\(.*?\[([^\]]*)\],? \);/);
    expect(deps).not.toBeNull();
    expect(deps![1]!.split(',').map((d) => d.trim())).toContain('scaleKey');
  });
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

/**
 * The side menu (walk G): after a live size change it kept its old layout, the
 * labels cut and the rows' tap areas no longer under the words drawn over
 * them. Its words are keyed the same way; the workspace chip is not (it would
 * load the workspace again on each remount).
 */
describe('the side menu lays its words out again at a new text size', () => {
  const file = 'src/components/drawer-content.tsx';
  const source = readSource(at(file));
  const sf = parseTsx(source, file);

  it('reads the live text size and turns it into a key', () => {
    expect(source).toMatch(/import \{[^}]*\buseWindowDimensions\b[^}]*\} from 'react-native';/);
    expect(source).toContain(
      "import { fontScaleKey, scrollsPinnedChrome } from '@/lib/dynamic-type-layout';",
    );
    expect(source).toContain('const { fontScale } = useWindowDimensions();');
    expect(source).toContain('const scaleKey = fontScaleKey(fontScale);');
  });

  it('keys the brand, each section of rows, the profile and Sign out; not the scroller or the chip', () => {
    expect(keyedIn(source, file)).toEqual([
      'BrandLockup `brand-${scaleKey}`',
      'View `${section.label ?? `section-${sIdx}`}-${scaleKey}`',
      'View `profile-${scaleKey}`',
      'Pressable `sign-out-${scaleKey}`',
    ]);
    walkJsx(sf, (el, ancestors) => {
      const tag = tagOf(el, sf);
      if (!SCROLLERS.has(tag) && !KEPT_MOUNTED.has(tag)) return;
      expect(isScaleKeyed(el, sf), tag).toBe(false);
      expect(
        ancestors.some((a) => isScaleKeyed(a, sf)),
        tag,
      ).toBe(false);
    });
  });
});

/**
 * Home's one-time new-look card (walk G, D2): it stayed at its old size, cut
 * off. The card is keyed inside AppearanceIntroNotice, so it is measured
 * again, while the component that says it to VoiceOver once stays mounted
 * (Home never keys it), so the announcement is not said again at each size.
 */
describe("Home's new-look card lays out again without being announced again", () => {
  const file = 'src/components/appearance-intro-notice.tsx';
  const source = readSource(at(file));

  it('the card is keyed on the text size; nothing else is', () => {
    expect(source).toContain('const scaleKey = fontScaleKey(fontScale);');
    expect(keyedIn(source, file)).toEqual(['AppearanceNoticeCard `intro-${scaleKey}`']);
  });

  it('the announce-once effect sits in the component above the key', () => {
    const effectAt = source.indexOf('AccessibilityInfo.announceForAccessibility(');
    const cardAt = source.indexOf('<AppearanceNoticeCard');
    expect(effectAt).toBeGreaterThan(-1);
    expect(effectAt).toBeLessThan(cardAt);
    expect(source).toMatch(
      /React\.useEffect\(\(\) => \{\s*if \(introVisible\) \{\s*AccessibilityInfo\.announceForAccessibility/,
    );
    // The effect follows introVisible only, never the size.
    expect(source).toMatch(/\}, \[introVisible\]\);/);
    // The card itself has no effect of its own to re-run.
    const card = readSource(at('src/components/appearance-fallback-notice.tsx'));
    const from = card.indexOf('export function AppearanceNoticeCard');
    const next = card.indexOf('\nexport ', from + 1);
    const body = card.slice(from, next === -1 ? undefined : next);
    expect(from).toBeGreaterThan(-1);
    expect(body).not.toMatch(/useEffect|useState|announceForAccessibility/);
  });

  it('Home renders it unkeyed, outside the keyed scroll content', () => {
    const home = 'app/(drawer)/(tabs)/index.tsx';
    const hsf = parseTsx(readSource(at(home)), home);
    let seen = 0;
    walkJsx(hsf, (el, ancestors) => {
      if (tagOf(el, hsf) !== 'AppearanceIntroNotice') return;
      seen += 1;
      expect(isScaleKeyed(el, hsf)).toBe(false);
      expect(ancestors.some((a) => isScaleKeyed(a, hsf))).toBe(false);
    });
    expect(seen).toBe(1);
  });
});

/** Every use of `tag` in `file` is unkeyed and under no text-size key. */
function neverRemounted(file: string, tag: string): number {
  const sf = parseTsx(readSource(at(file)), file);
  let seen = 0;
  walkJsx(sf, (el, ancestors) => {
    if (tagOf(el, sf) !== tag) return;
    seen += 1;
    expect(isScaleKeyed(el, sf), `${file} ${tag}`).toBe(false);
    expect(
      ancestors.some((a) => isScaleKeyed(a, sf)),
      `${file} ${tag}`,
    ).toBe(false);
  });
  return seen;
}

/** The keyed elements of `file` and, for each, whether `outer` encloses it. */
function keyedUnder(file: string, outer: (el: JsxNode, sf: ts.SourceFile) => boolean) {
  const sf = parseTsx(readSource(at(file)), file);
  const out: { key: string; under: boolean }[] = [];
  walkJsx(sf, (el, ancestors) => {
    if (!isScaleKeyed(el, sf)) return;
    out.push({ key: attrText(el, 'key', sf)!, under: ancestors.some((a) => outer(a, sf)) });
  });
  return { sf, out };
}

/**
 * The three shared pieces the owner approved on 2026-12-02 (walk G): the Tour
 * launcher, the Items and Books select bar and the menu's workspace chip.
 * Each keys only its words. What holds state or reads the workspace stays
 * mounted: the tour's offer, step, started-from-a-link marker and Modal; the
 * bar's role, permission and module hooks and its height report; the chip's
 * workspace hook and the switcher sheet.
 */
describe('the Tour launcher lays out again; the tour itself is never remounted', () => {
  const file = 'src/components/onboarding/mobile-tour.tsx';
  const source = readSource(at(file));
  const sf = parseTsx(source, file);

  it('keys only the launcher, on the live text size', () => {
    expect(source).toContain("import { fontScaleKey } from '@/lib/dynamic-type-layout';");
    expect(source).toContain('const scaleKey = fontScaleKey(fontScale);');
    expect(keyedIn(source, file)).toEqual(['Pressable `launcher-${scaleKey}`']);
    const launchers: JsxNode[] = [];
    walkJsx(sf, (el) => {
      if (isScaleKeyed(el, sf)) launchers.push(el);
    });
    expect(attrText(launchers[0]!, 'accessibilityLabel', sf)).toBe('`Start the ${tour.name} tour`');
  });

  it('the Modal and everything in it sit outside the key', () => {
    expect(neverRemounted(file, 'Modal')).toBe(1);
  });

  it('the state and the link marker live in the component, which no screen keys', () => {
    expect(source).toContain(
      "const [phase, setPhase] = React.useState<'idle' | 'offer' | 'running'>('idle');",
    );
    expect(source).toContain('const [step, setStep] = React.useState(0);');
    expect(source).toContain('const autoStarted = React.useRef(false);');
    for (const screen of [
      'app/(drawer)/(tabs)/index.tsx',
      'app/(drawer)/(tabs)/inventory.tsx',
      'src/screens/orders.tsx',
    ]) {
      expect(neverRemounted(screen, 'MobileTour'), screen).toBe(1);
    }
  });
});

describe('the select bar lays its words out again; the bar and its hooks stay mounted', () => {
  const file = 'src/components/count-select-bar.tsx';
  const source = readSource(at(file));

  it('keys the count and the actions, inside the frame that reports the height', () => {
    expect(source).toContain('const scaleKey = fontScaleKey(fontScale);');
    const { out } = keyedUnder(file, (el, s) => attr(el, 'onLayout', s) !== undefined);
    expect(out).toEqual([
      { key: '`count-${scaleKey}`', under: true },
      { key: '`actions-${scaleKey}`', under: true },
    ]);
  });

  it('the frame with onLayout is not keyed, so the height it reports follows the new words', () => {
    const sf = parseTsx(source, file);
    let frames = 0;
    walkJsx(sf, (el, ancestors) => {
      if (attr(el, 'onLayout', sf) === undefined) return;
      frames += 1;
      expect(isScaleKeyed(el, sf)).toBe(false);
      expect(ancestors.some((a) => isScaleKeyed(a, sf))).toBe(false);
    });
    expect(frames).toBe(1);
  });

  it('the size is read with the other hooks, before the bar returns nothing when hidden', () => {
    const read = source.indexOf('const { fontScale } = useWindowDimensions();');
    expect(read).toBeGreaterThan(source.indexOf('const { role } = useRole();'));
    expect(read).toBeLessThan(source.indexOf('if (!visible) return null;'));
  });

  it('no screen keys the bar itself (its hooks would load the workspace again)', () => {
    expect(neverRemounted('app/(drawer)/(tabs)/inventory.tsx', 'CountSelectBar')).toBe(1);
    expect(neverRemounted('app/(drawer)/(tabs)/books.tsx', 'CountSelectBar')).toBe(1);
  });
});

describe('the workspace chip lays its words out again; the chip and the sheet stay mounted', () => {
  const file = 'src/components/workspace-switcher.tsx';
  const source = readSource(at(file));

  it("keys only the chip's words, inside the Switch workspace button", () => {
    expect(source).toContain('const scaleKey = fontScaleKey(fontScale);');
    const { out } = keyedUnder(
      file,
      (el, s) => attrText(el, 'accessibilityLabel', s) === 'Switch workspace',
    );
    expect(out).toEqual([{ key: '`words-${scaleKey}`', under: true }]);
  });

  it('the size is read before the chip returns nothing while the workspace loads', () => {
    const read = source.indexOf('const { fontScale } = useWindowDimensions();');
    expect(read).toBeGreaterThan(source.indexOf('export function WorkspaceHeaderChip'));
    expect(read).toBeLessThan(source.indexOf('if (loading || orgs.length === 0) return null;'));
  });

  it('the menu keys neither the chip nor the sheet, so no load starts and an open sheet stays open', () => {
    expect(neverRemounted('src/components/drawer-content.tsx', 'WorkspaceHeaderChip')).toBe(1);
    expect(neverRemounted('src/components/drawer-content.tsx', 'WorkspaceSwitcherSheet')).toBe(1);
  });
});
