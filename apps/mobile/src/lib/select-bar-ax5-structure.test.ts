import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { attrText, parseTsx, readSource, tagOf, walkJsx } from './__fixtures__/jsx-touch-audit';

/**
 * N105 (walk T9, row N9): at the largest accessibility size on the iPhone SE
 * the select bar stood four lines tall and covered the list. The count, Clear
 * and Review had no ceiling (only Group, Ungroup and Start an order did), so
 * Clear drew far larger than Group; and five actions wrapped. Pinned here:
 * every word in the bar is capped the same way, and from the first
 * accessibility size the secondary actions fold into a More menu. The Group
 * review's heading scrolls with the records there, so the name field is
 * reachable.
 */
const ROOT = path.resolve(__dirname, '../..');
const BAR = 'src/components/count-select-bar.tsx';
const barSrc = readSource(path.join(ROOT, BAR));
const code = barSrc
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('the select bar caps every word the same way', () => {
  it('every Mono in the bar has a maxFontSizeMultiplier from capTo(..., TYPE_CEILING.control)', () => {
    const sf = parseTsx(barSrc, BAR);
    const monos: string[] = [];
    const bare: string[] = [];
    walkJsx(sf, (el) => {
      if (tagOf(el, sf) !== 'Mono') return;
      const cap = attrText(el, 'maxFontSizeMultiplier', sf);
      monos.push(cap ?? '');
      if (!cap || !cap.includes('TYPE_CEILING.control')) bare.push(el.getText(sf).slice(0, 60));
    });
    expect(monos.length).toBeGreaterThanOrEqual(5);
    expect(bare).toEqual([]);
  });
});

describe('the select bar folds into More at the accessibility sizes', () => {
  it('reads the rule from dynamic-type-layout and offers a More button', () => {
    expect(code).toContain('selectBarCollapses(fontScale)');
    expect(code).toMatch(/accessibilityLabel="More actions"/);
    expect(code).toContain('ActionSheetIOS');
  });

  it('the folded bar still carries Clear, Group, Ungroup and Start an order as menu choices', () => {
    for (const word of [
      'Clear',
      'GROUP_COPY.bulkAction',
      'UNGROUP_COPY.bulkAction',
      'START_ORDER_COPY',
    ]) {
      expect(code, word).toContain(word);
    }
    expect(code).toContain('cancelButtonIndex');
  });

  it('the menu is built from the pure choice list, each choice runs its own button function', () => {
    expect(code).toContain('selectBarMoreChoices({ canGroup, canUngroup, canStartOrder })');
    expect(code).toContain('clear: () => countSelection.clear(),');
    expect(code).toContain('group: () => void openGroup(),');
    expect(code).toContain('ungroup: () => void openUngroup(),');
    expect(code).toContain('startOrder,');
    expect(code).toContain('(i) => choices[i]?.run()');
    expect(code).toContain('label: LABELS[id],');
    expect(code).toContain(' group: GROUP_COPY.bulkAction,');
    expect(code).toContain(' ungroup: UNGROUP_COPY.bulkAction,');
    expect(code).toContain('run: actions[id],');
    expect(code).toContain('GROUP_COPY.bulkAction');
    expect(code).toContain('UNGROUP_COPY.bulkAction');
    expect(code).toContain('START_ORDER_COPY');
  });

  it('Review stays on the bar in both layouts', () => {
    expect(code).toContain('offers.review ?');
  });
});

describe('the Group review scrolls its heading at the accessibility sizes', () => {
  const file = 'app/group-selected.tsx';
  const src = readSource(path.join(ROOT, file));

  it('reads groupHeadScrolls and renders the heading inside the ScrollView then', () => {
    expect(src).toContain('groupHeadScrolls(fontScale)');
    expect(src).toContain(
      '{headScrolls ? <View style={{ marginHorizontal: lg ? -16 : -20 }}>{head}</View> : null}',
    );
    expect(src).toContain('{headScrolls ? null : head}');
  });
});

describe('the Ungroup review scrolls its heading at the accessibility sizes', () => {
  const file = 'app/ungroup-selected.tsx';
  const src = readSource(path.join(ROOT, file));

  it('reads groupHeadScrolls and renders the heading inside the ScrollView then, once', () => {
    expect(src).toContain('groupHeadScrolls(fontScale)');
    expect(src).toContain('{headScrolls ? null : head}');
    expect(src).toContain(
      '{headScrolls ? <View style={{ marginHorizontal: lg ? -16 : -20 }}>{head}</View> : null}',
    );
  });
});
