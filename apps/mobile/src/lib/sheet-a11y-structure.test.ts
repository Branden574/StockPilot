import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
  TOUCHABLE_TAG,
  attr,
  attrText,
  listTsx,
  hasContent,
  parseTsx,
  readSource,
  tagOf,
  walkJsx,
  type JsxNode,
} from './__fixtures__/jsx-touch-audit';

/**
 * STRUCTURE PINS: each converted sheet exposes its fields and buttons to
 * VoiceOver as SEPARATE elements.
 *
 * The mobile suite has no React Native renderer (vitest runs pure modules in
 * node; there is no @testing-library/react-native), so this reads the element
 * tree the screen declares, with the TypeScript parser, and asserts the shape
 * that decides what iOS exposes:
 *
 *  - An element is folded into its nearest ACCESSIBLE ancestor. A Pressable is
 *    accessible by default; a plain View is not. So a TextInput or a Button is
 *    its own VoiceOver element exactly when no ancestor is a touchable or a
 *    View marked `accessible`.
 *  - The scrim is a separate element, so it must say what it does: a "Close"
 *    button.
 *  - `accessibilityViewIsModal` on the container keeps VoiceOver inside the
 *    open sheet (iOS; it also stops Fabric flattening the container away).
 *  - The scrim sets `onAccessibilityTap` to its close handler. In RN 0.86
 *    Fabric, RCTViewComponentView `accessibilityActivate` returns YES only
 *    when that prop is set (Pressable does not add it). Otherwise UIKit falls
 *    back to a synthetic touch at the CENTRE of the scrim's frame, which is
 *    the container's centre, and hit-testing picks the card whenever the card
 *    covers that point (every centred dialog; Adjust stock with the keyboard
 *    up). The "Close" element then did not close. The container sets
 *    `onAccessibilityEscape` to the same handler (two-finger scrub).
 *  - Every other control in the card is announced as a button with a name.
 *
 * The defect this pins (simulator walk 2026-09-25): the Adjust stock card was
 * a `Pressable onPress={() => undefined}` inside a scrim Pressable, and
 * VoiceOver read the whole sheet as one label with the CHANGE field and the
 * Confirm button unreachable.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');

type Tree = { sf: ts.SourceFile; nodes: { el: JsxNode; ancestors: JsxNode[] }[] };

function treeOf(file: string, root?: ts.Node): Tree {
  const sf = parseTsx(readSource(path.join(MOBILE_ROOT, file)), file);
  const nodes: Tree['nodes'] = [];
  walkJsx(root ?? sf, (el, ancestors) => nodes.push({ el, ancestors: [...ancestors] }));
  return { sf, nodes };
}

function functionNamed(sf: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const fn = sf.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name,
  );
  if (!fn) throw new Error(`function ${name} not found`);
  return fn;
}

function jsxChildren(el: JsxNode): JsxNode[] {
  if (!ts.isJsxElement(el)) return [];
  return el.children.filter(
    (ch): ch is ts.JsxElement | ts.JsxSelfClosingElement =>
      ts.isJsxElement(ch) || ts.isJsxSelfClosingElement(ch),
  );
}

/** The text a node renders, flattened: JSX text plus string literals inside expressions. */
function textOf(node: ts.Node, sf: ts.SourceFile): string {
  let out = '';
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) out += n.text;
    else if (ts.isStringLiteral(n) && !ts.isJsxAttribute(n.parent)) out += n.text;
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out.replace(/\s+/g, ' ').trim();
}

/** Why this element is NOT its own VoiceOver element, or null when it is. */
function collapsedBy(ancestors: JsxNode[], sf: ts.SourceFile): string | null {
  for (const a of ancestors) {
    const tag = tagOf(a, sf);
    if (TOUCHABLE_TAG.test(tag)) return `inside <${tag}>`;
    const accessible = attrText(a, 'accessible', sf);
    if (accessible !== undefined && accessible !== 'false') return `inside <${tag} accessible>`;
  }
  return null;
}

type SheetShape = { container: JsxNode; scrim: JsxNode; next: JsxNode; card: JsxNode };

/** Container -> [scrim, card] (bottom sheet) or [scrim, box-none layer -> card] (centred dialog). */
function shapeAround(anchor: { el: JsxNode; ancestors: JsxNode[] }, sf: ts.SourceFile): SheetShape {
  const idx = anchor.ancestors.findIndex((a) => attrText(a, 'accessibilityViewIsModal', sf) === 'true');
  if (idx < 0) throw new Error('no accessibilityViewIsModal container above the anchor');
  const container = anchor.ancestors[idx]!;
  const [scrim, next, ...rest] = jsxChildren(container);
  if (!scrim || !next || rest.length > 0) throw new Error('container must hold exactly [scrim, sheet]');
  const layered = attrText(next, 'pointerEvents', sf) === 'box-none';
  const card = layered ? jsxChildren(next)[0] : next;
  if (!card) throw new Error('no card');
  return { container, scrim, next, card };
}

describe('Adjust stock sheet (app/item/[id].tsx AdjustModalContent)', () => {
  const file = 'app/item/[id].tsx';
  const base = treeOf(file);
  const { sf } = base;
  const { nodes } = treeOf(file, functionNamed(sf, 'AdjustModalContent'));

  const find = (pred: (el: JsxNode) => boolean, what: string) => {
    const hits = nodes.filter((n) => pred(n.el));
    if (hits.length !== 1) throw new Error(`${what}: expected 1, found ${hits.length}`);
    return hits[0]!;
  };
  const changeField = find(
    (el) => tagOf(el, sf) === 'TextInput' && attrText(el, 'value', sf) === 'delta',
    'CHANGE field',
  );
  // 2026-12: the reason is no longer one free-text box but the required
  // reason list, StockReasonFields (its chips are the shared Chip, each its
  // own button; its details box the shared Field). What this pins is
  // unchanged: the control sits in the card and nothing above it folds it.
  const reasonField = find(
    (el) => tagOf(el, sf) === 'StockReasonFields' && attrText(el, 'value', sf) === 'reason',
    'REASON field',
  );
  const cancel = find((el) => tagOf(el, sf) === 'Button' && textOf(el, sf) === 'Cancel', 'Cancel');
  const confirm = find(
    (el) => tagOf(el, sf) === 'Button' && textOf(el, sf).includes('Confirm'),
    'Confirm',
  );
  const controls = { changeField, reasonField, cancel, confirm };

  it.each(Object.keys(controls))('%s is its own accessibility element', (key) => {
    const n = controls[key as keyof typeof controls];
    expect(collapsedBy(n.ancestors, sf)).toBeNull();
  });

  // 2026-12: the sheet's shape (scrim, card, scroll, fixed actions) is the
  // shared AdjustSheetFrame; this screen only fills its slots. The frame's own
  // shape is pinned below, for both callers at once.
  it('both fields sit in the frame scroll body and both buttons in its fixed actions', () => {
    const frame = nodes.find((n) => tagOf(n.el, sf) === 'AdjustSheetFrame');
    expect(frame).toBeDefined();
    const actionsAttr = (frame!.el as ts.JsxElement).openingElement.attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'actions',
    );
    expect(actionsAttr).toBeDefined();
    const inActions = (n: { el: JsxNode }) =>
      n.el.getStart(sf) >= actionsAttr!.getStart(sf) && n.el.getEnd() <= actionsAttr!.getEnd();
    expect(inActions(cancel)).toBe(true);
    expect(inActions(confirm)).toBe(true);
    expect(inActions(changeField)).toBe(false);
    expect(inActions(reasonField)).toBe(false);
    for (const n of [changeField, reasonField]) expect(n.ancestors).toContain(frame!.el);
    // No second implementation of the shape in this function.
    for (const tag of ['KeyboardAvoidingView', 'ScrollView', 'Pressable']) {
      expect(nodes.some((x) => tagOf(x.el, sf) === tag)).toBe(false);
    }
  });

  it('keeps the look: same scrim colour per theme', () => {
    const frame = nodes.find((n) => tagOf(n.el, sf) === 'AdjustSheetFrame')!;
    const attr = (frame.el as ts.JsxElement).openingElement.attributes.properties.find(
      (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'scrimStyle',
    );
    expect(attr?.getText(sf)).toContain("mode === 'dark' ? 'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'");
  });

  it('the Button primitive is itself one element (a Pressable root, never accessible={false}) announced as a button', () => {
    const btn = treeOf('src/components/ui/button.tsx');
    const root = btn.nodes.find((n) => n.ancestors.length === 0);
    expect(root && tagOf(root.el, btn.sf)).toBe('Pressable');
    expect(root && attrText(root.el, 'accessible', btn.sf)).toBeUndefined();
    expect(root && attrText(root.el, 'accessibilityRole', btn.sf)).toBe('button');
  });
});

/**
 * Every converted spot, by the heading its card shows. `layout` pins the
 * geometry each one had before: bottom sheets anchor the card at the foot of
 * the container; centred dialogs keep their 24pt inset on a box-none layer so
 * the scrim still dims the whole screen.
 */
const CONVERTED: {
  file: string;
  heading: string;
  layout: 'bottom' | 'centred';
  close: string;
  scrim: string;
}[] = [
  { file: 'app/item/[id].tsx', heading: 'EDIT NOTE', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  // ADJUST STOCK (item screen and scan tab) is the shared AdjustSheetFrame: pinned in its own block below.
  { file: 'app/item/[id].tsx', heading: 'SET STATUS', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  { file: 'app/item/[id].tsx', heading: 'ADD SERIALS', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  { file: 'app/order/[id].tsx', heading: 'Customer signature', layout: 'centred', close: '() => setSigOpen(false)', scrim: "'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'" },
  { file: 'app/order/[id].tsx', heading: 'Deny this request?', layout: 'centred', close: 'dismissDenyModal', scrim: "'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'" },
  { file: 'app/order/[id].tsx', heading: 'Reopen picking?', layout: 'centred', close: 'dismissReopenModal', scrim: "'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'" },
  { file: 'src/components/biometric-optin-sheet.tsx', heading: 'ONE-TAP SIGN-IN', layout: 'bottom', close: 'onDismiss', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  // F1-4 photo evidence: built in the converted shape from the start.
  { file: 'src/components/exception-evidence-sheets.tsx', heading: 'Add a photo', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'" },
  { file: 'src/components/exception-evidence-sheets.tsx', heading: 'Remove this photo?', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'" },
  // F2-2: the line sheet now carries a short line's fixes (the completion and
  // departure confirms open it), so VoiceOver must reach each of them.
  { file: 'src/components/edit-order-line-sheet.tsx', heading: 'Edit line', layout: 'bottom', close: 'requestClose', scrim: "'rgba(0,0,0,0.6)' : 'rgba(14,15,13,0.4)'" },
  // Book Order Totals: the charter and dates sheets (plan 5) and the filters
  // sheet they were split from, so every row, tile, field and button in
  // them stays its own VoiceOver element.
  { file: 'src/components/book-order-charter-sheet.tsx', heading: 'CHARTER', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  { file: 'src/components/book-order-dates-sheet.tsx', heading: 'ORDERS PLACED', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  { file: 'src/components/book-order-filters-sheet.tsx', heading: 'FILTERS', layout: 'bottom', close: 'onClose', scrim: "'rgba(0,0,0,0.55)' : 'rgba(14,15,13,0.35)'" },
  // The four redesign P5.6 sheets (move-stock-modal, remove-from-rack-modal,
  // item-history-sheet, exception-recount-sheet) put the modal container and
  // the card in different functions, which this shape check cannot follow, so
  // the sweep below covers them (viewIsModal, escape, tap, named Close scrim).
];

describe.each(CONVERTED)('$file — "$heading"', ({ file, heading, layout, close, scrim }) => {
  const { sf, nodes } = treeOf(file);
  const anchors = nodes.filter(
    (n) => jsxChildren(n.el).length === 0 && textOf(n.el, sf).includes(heading),
  );

  it('has one heading to anchor on', () => {
    expect(anchors).toHaveLength(1);
  });

  const anchor = () => {
    if (anchors.length !== 1) throw new Error(`heading "${heading}" found ${anchors.length} times`);
    return anchors[0]!;
  };
  const shapeOf = () => shapeAround(anchor(), sf);

  it('the scrim is a childless, labelled Close button that closes the sheet', () => {
    const shape = shapeOf();
    expect(tagOf(shape.scrim, sf)).toBe('Pressable');
    expect(hasContent(shape.scrim)).toBe(false);
    expect(attrText(shape.scrim, 'onPress', sf)).toBe(close);
    expect(attrText(shape.scrim, 'accessibilityRole', sf)).toBe('button');
    expect(attrText(shape.scrim, 'accessibilityLabel', sf)).toBe('Close');
    const style = attrText(shape.scrim, 'style', sf) ?? '';
    expect(style).toContain('StyleSheet.absoluteFill');
    expect(style).toContain(scrim);
  });

  it('a VoiceOver double-tap on the scrim closes (onAccessibilityTap), and so does the escape scrub', () => {
    const shape = shapeOf();
    // Same handler as onPress: without it iOS injects a tap at the scrim's
    // centre, and the card sits on that point in this sheet or dialog.
    expect(attrText(shape.scrim, 'onAccessibilityTap', sf)).toBe(close);
    expect(attrText(shape.container, 'onAccessibilityEscape', sf)).toBe(close);
  });

  it('every button in the card is announced as a button with a name', () => {
    const shape = shapeOf();
    const buttons = nodes.filter(
      (n) => n.ancestors.includes(shape.card) && ['Button', 'Pressable'].includes(tagOf(n.el, sf)),
    );
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      const tag = tagOf(b.el, sf);
      const where = `${tag} at line ${sf.getLineAndCharacterOfPosition(b.el.getStart(sf)).line + 1}`;
      const name = attrText(b.el, 'accessibilityLabel', sf) ?? textOf(b.el, sf);
      expect(name, `${where} has no accessible name`).not.toBe('');
      // The Button primitive carries the role itself (pinned above).
      if (tag === 'Pressable') {
        expect(attrText(b.el, 'accessibilityRole', sf), `${where} has no button role`).toBe('button');
      }
    }
  });

  it('nothing between the container and the card content is a touchable', () => {
    // Checked before the shape lookup, so the pre-fix tree fails HERE with
    // the reason ("inside <Pressable>"), not with a missing container.
    expect(collapsedBy(anchor().ancestors, sf)).toBeNull();
    const shape = shapeOf();
    expect(tagOf(shape.card, sf)).toBe('View');
    expect(collapsedBy([shape.container, shape.next, shape.card], sf)).toBeNull();
    // Every control in the card: fields, buttons and inner Pressables stay
    // reachable on their own.
    const controls = nodes.filter(
      (n) =>
        n.ancestors.includes(shape.card) &&
        ['TextInput', 'Button', 'Pressable'].includes(tagOf(n.el, sf)),
    );
    expect(controls.length).toBeGreaterThan(0);
    for (const ctl of controls) {
      const above = ctl.ancestors.slice(ctl.ancestors.indexOf(shape.card));
      expect(collapsedBy(above, sf)).toBeNull();
    }
    const card = nodes.find((n) => n.el === shape.card)!;
    expect(card.ancestors).toContain(shape.container);
  });

  it(`keeps the ${layout} layout`, () => {
    const shape = shapeOf();
    const containerStyle = attrText(shape.container, 'style', sf) ?? '';
    if (layout === 'bottom') {
      expect(shape.next).toBe(shape.card);
      // biometric-optin-sheet names the same style `styles.container`.
      expect(
        containerStyle.includes("justifyContent: 'flex-end'") ||
          containerStyle === 'styles.container',
      ).toBe(true);
    } else {
      expect(attrText(shape.next, 'pointerEvents', sf)).toBe('box-none');
      const layer = attrText(shape.next, 'style', sf) ?? '';
      expect(layer).toContain("justifyContent: 'center'");
      expect(layer).toContain('padding: 24');
      // The scrim's parent is unpadded, so it dims the full screen.
      expect(containerStyle).not.toContain('padding');
      // Classic's card; Liquid Glass lays its dialog card over it in a
      // branch of its own (folded away by the Classic projection).
      const card = '{ backgroundColor: c.card, borderRadius: 16, padding: 18, gap: 12 }';
      expect([card, `[${card}, lg && glassOrderStyles(lg).dialog,]`]).toContain(
        (attrText(shape.card, 'style', sf) ?? '').replace(/\s+/g, ' ').replace(/\[ /g, '[').replace(/ \]/g, ']'),
      );
    }
  });
});

it('the Customer signature X is a button named "Close" (an icon has no text to read)', () => {
  const file = 'app/order/[id].tsx';
  const { sf, nodes } = treeOf(file);
  const xs = nodes.filter(
    (n) =>
      tagOf(n.el, sf) === 'Pressable' &&
      attrText(n.el, 'onPress', sf) === '() => setSigOpen(false)' &&
      jsxChildren(n.el).some((ch) => tagOf(ch, sf) === 'X'),
  );
  expect(xs).toHaveLength(1);
  expect(attrText(xs[0]!.el, 'accessibilityRole', sf)).toBe('button');
  expect(attrText(xs[0]!.el, 'accessibilityLabel', sf)).toBe('Close');
});

it('biometric-optin-sheet keeps its bottom-anchored container style', () => {
  const src = readSource(path.join(MOBILE_ROOT, 'src/components/biometric-optin-sheet.tsx'));
  expect(src).toMatch(/container: \{\s*flex: 1,\s*justifyContent: 'flex-end',\s*\}/);
});

describe('Adjust stock sheet: text fields have spoken names', () => {
  it('CHANGE and REASON fields carry accessibilityLabel, so VoiceOver does not read the placeholder', () => {
    const src = readFileSync(path.resolve(__dirname, '../../app/item/[id].tsx'), 'utf8');
    expect(src).toMatch(/placeholder="e\.g\. -3 or 12"\s*\n\s*accessibilityLabel="Change, plus adds, minus removes"/);
    // 2026-12: the reason's details box moved into StockReasonFields; it is
    // named by its label's words, never left to its placeholder.
    const reason = readFileSync(
      path.resolve(__dirname, '../components/stock-reason-fields.tsx'),
      'utf8',
    );
    expect(reason).toMatch(
      /placeholder="What happened, in a few words"\s*\n\s*accessibilityLabel=\{detailsLabel\}/,
    );
  });
});

/**
 * THE SHARED ADJUST STOCK FRAME (src/components/adjust-sheet-frame.tsx, used
 * by the item screen's AdjustModalContent and the scan tab's
 * ManualAdjustSheet). Phone walk 2026-12-01, AX5: the item sheet had no
 * scroll, its heading, name and Change field ran off the top and the clock
 * overlapped it; the scan tab's scrolling sheet with fixed Cancel/Confirm was
 * right. Both now are this one frame.
 */
describe('AdjustSheetFrame (the Adjust stock sheet shape, item screen and scan tab)', () => {
  const file = 'src/components/adjust-sheet-frame.tsx';
  const { sf, nodes } = treeOf(file, functionNamed(parseTsx(readSource(path.join(MOBILE_ROOT, file)), file), 'AdjustSheetFrame'));
  const src = readSource(path.join(MOBILE_ROOT, file));
  const scroll = nodes.filter((n) => tagOf(n.el, sf) === 'ScrollView');
  const shapeOf = () => {
    expect(scroll).toHaveLength(1);
    return shapeAround(scroll[0]!, sf);
  };

  it('the scrim is a separate, childless "Close" button behind the card, with the VoiceOver closes', () => {
    const { scrim, container, card } = shapeOf();
    expect(tagOf(scrim, sf)).toBe('Pressable');
    expect(hasContent(scrim)).toBe(false);
    expect(attrText(scrim, 'onPress', sf)).toBe('onClose');
    expect(attrText(scrim, 'onAccessibilityTap', sf)).toBe('onClose');
    expect(attrText(scrim, 'accessibilityRole', sf)).toBe('button');
    expect(attrText(scrim, 'accessibilityLabel', sf)).toBe('Close');
    expect(attrText(scrim, 'style', sf)).toContain('StyleSheet.absoluteFill');
    expect(attrText(container, 'onAccessibilityEscape', sf)).toBe('onClose');
    const kids = jsxChildren(container);
    expect(kids).toHaveLength(2);
    expect(kids[0]).toBe(scrim);
    expect(kids[1]).toBe(card);
  });

  it('the container is bottom-anchored inside the keyboard wrapper; the card is a plain View', () => {
    const { container, card } = shapeOf();
    expect(attrText(container, 'accessibilityViewIsModal', sf)).toBe('true');
    const style = attrText(container, 'style', sf) ?? '';
    expect(style).toContain('flex: 1');
    expect(style).toContain("justifyContent: 'flex-end'");
    const parent = scroll[0]!.ancestors[scroll[0]!.ancestors.indexOf(container) - 1];
    expect(parent && tagOf(parent, sf)).toBe('KeyboardAvoidingView');
    expect(tagOf(card, sf)).toBe('View');
    for (const prop of ['onPress', 'onLongPress', 'accessible', 'onStartShouldSetResponder']) {
      expect(attrText(card, prop, sf)).toBeUndefined();
    }
  });

  it('the body scrolls inside the card and shrinks to the room left; the actions are fixed under it', () => {
    const { card } = shapeOf();
    const body = scroll[0]!;
    expect(body.ancestors[body.ancestors.length - 1]).toBe(card);
    expect(attrText(body.el, 'keyboardShouldPersistTaps', sf)).toBe('handled');
    expect(attrText(body.el, 'style', sf)).toBe('styles.body');
    expect(src).toMatch(/body: \{ flexShrink: 1 \}/);
    // [top, ScrollView, actions row] in that order: the row is the card's
    // last child and is NOT inside the ScrollView.
    const kids = jsxChildren(card);
    expect(kids).toHaveLength(2);
    expect(kids[0]).toBe(body.el);
    expect(attrText(kids[1]!, 'style', sf)).toBe('styles.actions');
    expect(nodes.some((n) => n.ancestors.includes(body.el) && attrText(n.el, 'style', sf) === 'styles.actions')).toBe(false);
  });

  it('the card stays below the top safe area and the keyboard wrapper (exceptionSheetLayout)', () => {
    const { card } = shapeOf();
    expect(src).toContain("import { useSafeAreaInsets } from 'react-native-safe-area-context';");
    expect(src).toMatch(/topInset: insets\.top/);
    expect(src).toMatch(/availableHeight,/);
    expect(attrText(card, 'style', sf)).toContain('maxHeight: sheetMaxHeight');
    expect(src).toMatch(/onLayout=\{\(e\) => setAvailableHeight\(e\.nativeEvent\.layout\.height\)\}/);
  });

  it('keeps the card shape and has no drag-to-close (the app closes sheets by Cancel, the scrim or the escape scrub)', () => {
    expect(src).toMatch(/borderTopLeftRadius: 24,\s*borderTopRightRadius: 24,\s*paddingTop: 12,\s*paddingBottom: 36,\s*paddingHorizontal: 22/);
    expect(src).not.toMatch(/PanResponder|Gesture|onSwipe/);
  });

  it('both Adjust stock sheets use the frame and carry no sheet shape of their own', () => {
    for (const [f, fn] of [
      ['src/components/manual-adjust-sheet.tsx', 'SheetContent'],
      ['app/item/[id].tsx', 'AdjustModalContent'],
    ] as const) {
      const t = parseTsx(readSource(path.join(MOBILE_ROOT, f)), f);
      const inner: JsxNode[] = [];
      walkJsx(functionNamed(t, fn), (el) => inner.push(el));
      const tags = inner.map((el) => tagOf(el, t));
      expect(tags, f).toContain('AdjustSheetFrame');
      for (const tag of ['KeyboardAvoidingView', 'ScrollView']) expect(tags, `${f} ${tag}`).not.toContain(tag);
    }
  });
});

/**
 * SWEEP: every `<Modal transparent>` in the app (docket B30, slice 6.1).
 *
 * A transparent Modal draws its own scrim, so VoiceOver needs the same three
 * things the converted sheets above pin: a container marked
 * `accessibilityViewIsModal`, the two-finger escape scrub
 * (`onAccessibilityEscape`), and a scrim named "Close" with
 * `onAccessibilityTap`. Counted per file: a file with N transparent Modals
 * needs at least N of each. Files are listed here, not skipped silently.
 */
describe('every transparent Modal is a VoiceOver-safe sheet', () => {
  const files = listTsx(path.join(MOBILE_ROOT, 'app'), path.join(MOBILE_ROOT, 'src'));
  const rows = files.flatMap((abs) => {
    const rel = path.relative(MOBILE_ROOT, abs);
    const src = readFileSync(abs, 'utf8');
    if (!src.includes('<Modal')) return [];
    const { nodes, sf } = treeOf(rel);
    const modals = nodes.filter((n) => tagOf(n.el, sf) === 'Modal' && attrText(n.el, 'transparent', sf) !== undefined && attrText(n.el, 'transparent', sf) !== 'false');
    if (modals.length === 0) return [];
    // AdjustSheetFrame is the shared shape pinned above: it supplies all four.
    const frames = nodes.filter((n) => tagOf(n.el, sf) === 'AdjustSheetFrame').length;
    const count = (name: string) => frames + nodes.filter((n) => attr(n.el, name, sf) !== undefined).length;
    // The scrim is the Pressable that takes the VoiceOver double tap; it must
    // be a named button (its label may be a constant, so only presence is read).
    const closeScrims =
      frames +
      nodes.filter(
        (n) =>
          attr(n.el, 'onAccessibilityTap', sf) !== undefined &&
          attrText(n.el, 'accessibilityRole', sf) === 'button' &&
          attr(n.el, 'accessibilityLabel', sf) !== undefined,
      ).length;
    return [
      {
        rel,
        modals: modals.length,
        viewIsModal: count('accessibilityViewIsModal'),
        escape: count('onAccessibilityEscape'),
        tap: count('onAccessibilityTap'),
        closeScrims,
      },
    ];
  });

  it('finds the transparent Modals (the sweep is not vacuous)', () => {
    expect(rows.length).toBeGreaterThan(20);
  });

  /**
   * Transparent Modals that are NOT scrim sheets, or that miss one of the
   * three, with the reason. Each entry is exact: when a gap is closed the
   * entry must be deleted, so this list only ever shrinks.
   */
  const KNOWN_GAPS: Record<string, { missing: ('viewIsModal' | 'escape' | 'tap' | 'closeScrims')[]; why: string }> = {
    'app/order/[id].tsx': {
      missing: ['viewIsModal', 'escape', 'tap', 'closeScrims'],
      why: 'the photo viewer is one full-screen "Tap anywhere to close" button, no scrim and no card',
    },
    'src/components/photo-viewer.tsx': {
      missing: ['viewIsModal', 'escape', 'tap', 'closeScrims'],
      why: 'full-screen viewer: the photo is a "tap to close" button and a named "Close photo viewer" chip; no scrim',
    },
    'src/components/maintenance-photo-grid.tsx': {
      missing: ['viewIsModal', 'escape', 'tap', 'closeScrims'],
      why: 'full-screen viewer with a named "Close photo viewer" chip; no scrim',
    },
    'src/components/scanner-tip.tsx': {
      missing: ['escape', 'tap', 'closeScrims'],
      why: 'a one-time tip whose own button is the only way out (by design); owner decides whether the escape scrub may dismiss it',
    },
    'src/components/onboarding/whats-new.tsx': {
      missing: ['tap', 'closeScrims'],
      why: 'the scrim is a named button but has no onAccessibilityTap; adding it moves the Classic pin (glass-classic-pins.test.ts), owner call',
    },
    'src/components/onboarding/mobile-tour.tsx': {
      missing: ['tap', 'closeScrims'],
      why: 'the scrim is a named button but has no onAccessibilityTap; adding it moves the Classic pin (glass-classic-pins.test.ts), owner call',
    },
  };

  it.each(rows.map((r) => [r.rel, r] as const))('%s', (_rel, r) => {
    const gap = KNOWN_GAPS[r.rel];
    const have = {
      viewIsModal: r.viewIsModal >= r.modals,
      escape: r.escape >= r.modals,
      tap: r.tap >= r.modals,
      closeScrims: r.closeScrims >= r.modals,
    };
    const missing = (Object.keys(have) as (keyof typeof have)[]).filter((k) => !have[k]);
    expect(missing, gap ? `listed gap (${gap.why})` : 'a transparent Modal that is not a VoiceOver-safe sheet').toEqual(
      gap ? gap.missing : [],
    );
  });
});
