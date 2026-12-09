import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * THE OPEN ITEM TAB MEASURES ITS TEXT AGAIN AT A NEW TEXT SIZE (docket B61,
 * part 3).
 *
 * After a live text-size change the open tab's rows and cards of the item
 * screen kept the old text size until another tab was opened (walk 7 shots
 * 07-ipad-xxxl-live-activity and 07-se-ax1-overview). B60 keyed only the
 * stateless header and tabs, because the contents held state: each movement
 * card's note sheet, SerialsCard's rows and sheets, the count card's retry.
 * The fix (option B of #420): the movement note sheet lives on the screen, so
 * the Movements and Activity blocks are keyed whole; the Overview is keyed in
 * two fragments around SerialsCard (so its rows and sheets keep their state),
 * and SerialsCard keys its own card inside.
 *
 * These read the source: the phone suite has no renderer. NEEDS A RUN: only a
 * simulator proves the relayout (see the pull request).
 */

const SRC = readFileSync(path.resolve(__dirname, '../../app/item/[id].tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const between = (from: string, to: string) => {
  const a = SRC.indexOf(from);
  expect(a, from).toBeGreaterThan(-1);
  const b = SRC.indexOf(to, a);
  expect(b, to).toBeGreaterThan(a);
  return SRC.slice(a, b);
};

describe('the open item tab after a live text-size change (B61 part 3)', () => {
  it('the movement note sheet is one sheet on the screen, not one inside every card', () => {
    const card = between('function MovementCard(', 'function MovementNoteModal(');
    expect(card).not.toContain('<MovementNoteModal');
    expect(card).not.toContain('noteOpen');
    expect(card).toContain('onEditNote');
    const screen = between('export default function ItemDetail', 'function TabButton(');
    expect(screen.match(/<MovementNoteModal/g)).toHaveLength(1);
    expect(screen).toContain('const [noteMovement, setNoteMovement]');
    // Saving still reflects the note in both lists, then closes the sheet.
    expect(screen).toMatch(/handleNoteSaved\(noteMovement\.id, note\);\s*setNoteMovement\(null\);/);
  });

  it('both tabs hand the card the one sheet, and nothing else holds a note sheet', () => {
    const movements = between("{tab === 'movements' ? (", "{tab === 'activity' ? (");
    const activity = between("{tab === 'activity' ? (", '</ScrollView>');
    for (const block of [movements, activity]) {
      expect(block).toContain('onEditNote={setNoteMovement}');
      expect(block).not.toContain('onNoteSaved');
    }
  });

  it('the Movements and Activity blocks are keyed whole on the text size', () => {
    expect(SRC).toMatch(
      /\{tab === 'movements' \? \(\s*<View key=\{`movements-\$\{scaleKey\}`\}/,
    );
    expect(SRC).toMatch(/\{tab === 'activity' \? \(\s*<View key=\{`activity-\$\{scaleKey\}`\}/);
  });

  it('the Overview is keyed in two fragments around SerialsCard, which keeps its state', () => {
    const overview = between("{tab === 'overview' ? (", "{tab === 'movements' ? (");
    const top = overview.indexOf('<React.Fragment key={`overview-top-${scaleKey}`}>');
    const serials = overview.indexOf('<SerialsCard');
    const bottom = overview.indexOf('<React.Fragment key={`overview-bottom-${scaleKey}`}>');
    expect(top).toBeGreaterThan(-1);
    expect(serials).toBeGreaterThan(top);
    expect(bottom).toBeGreaterThan(serials);
    // The first fragment is closed before SerialsCard; SerialsCard sits in none.
    const closeTop = overview.indexOf('</React.Fragment>', top);
    expect(closeTop).toBeGreaterThan(top);
    expect(closeTop).toBeLessThan(serials);
    expect(overview.slice(closeTop, serials)).not.toContain('<React.Fragment key=');
    // The Overview's own container is not keyed (that would remount SerialsCard).
    expect(overview.slice(0, top)).not.toContain('key=');
  });

  it('SerialsCard keys its own card on the text size, not its sheets or state', () => {
    const serials = between('function SerialsCard(', 'const SERIAL_PILL_STATUS');
    expect(serials).toContain('const scaleKey = fontScaleKey(fontScale);');
    expect(serials).toContain('<Card key={`serials-${scaleKey}`} padding={0}>');
    expect(serials.match(/key=\{`serials-/g)).toHaveLength(1);
  });

  // Added by wave4/phone-small-fixes (N38b, REVIEW-DRAFTS-945-949.md note 3 of #947): the structure walk in
  // item-screens-structure.test.ts covers only the four header keys, so nothing else stopped a later stateful
  // component being added inside the four tab blocks that are keyed whole. A remount on a text-size change would then
  // drop what that component holds. This walks the four blocks against the tags they hold today and checks the
  // components they draw hold no state of their own.
  it('the four keyed tab blocks hold only the tags they hold today, and the parts they draw keep no state', () => {
    const overview = between("{tab === 'overview' ? (", "{tab === 'movements' ? (");
    const top = overview.indexOf('<React.Fragment key={`overview-top-${scaleKey}`}>');
    const serials = overview.indexOf('<SerialsCard');
    const bottom = overview.indexOf('<React.Fragment key={`overview-bottom-${scaleKey}`}>');
    const blocks: Record<string, string> = {
      'overview-top': overview.slice(top, serials),
      'overview-bottom': overview.slice(bottom),
      movements: between("{tab === 'movements' ? (", "{tab === 'activity' ? ("),
      activity: between("{tab === 'activity' ? (", '</ScrollView>'),
    };
    // ItemVerificationCard keeps one flag (its Try again button); a change of size mid read leaves that button live
    // for a second read at most, and sends no write (REVIEW-DRAFTS-945-949.md, #947 note 1).
    const allowed = new Set([
      'ActivityIndicator',
      'ArrowLeftRight',
      'ArrowUpRight',
      'AuditCard',
      'Body',
      'Boxes',
      'Button',
      'Card',
      'ClipboardCheck',
      'Display',
      'Em',
      'Eyebrow',
      'GlassItemFigures',
      'Hair',
      'History',
      'ItemVerificationCard',
      'LoadMoreFooter',
      'MetaRow',
      'Mono',
      'MovementCard',
      'PackageMinus',
      'Pill',
      'Pressable',
      'QuickBtn',
      'React.Fragment',
      'View',
      'Wrench',
    ]);
    for (const [name, block] of Object.entries(blocks)) {
      expect(block.length, name).toBeGreaterThan(0);
      expect(block, name).not.toContain('<SerialsCard');
      for (const tag of new Set([...block.matchAll(/<([A-Z][A-Za-z0-9.]*)/g)].map((m) => m[1]!))) {
        expect(allowed.has(tag), `${name} holds <${tag}>: add it here only if it keeps no state`).toBe(true);
      }
    }
    const hooks = /\b(useState|useReducer|useRef|useEffect|useLayoutEffect)\b/;
    const bodyOf = (fn: string) => {
      const a = SRC.indexOf(`function ${fn}(`);
      expect(a, fn).toBeGreaterThan(-1);
      const rest = SRC.slice(a + 1);
      const end = rest.search(/\n(function |const [A-Z_]+ = |export )/);
      return end === -1 ? rest : rest.slice(0, end);
    };
    for (const fn of ['MovementCard', 'AuditCard', 'LoadMoreFooter', 'QuickBtn', 'MetaRow']) {
      expect(bodyOf(fn), `${fn} holds state a remount would lose`).not.toMatch(hooks);
    }
  });

  it('the tab scroller itself is never keyed (it would go back to the top)', () => {
    expect(SRC).not.toMatch(/<ScrollView[^>]*key=/);
  });
});
