import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { shouldStackRow } from './dynamic-type-layout';
import { parseTsx, readSource, tagOf, walkJsx } from './__fixtures__/jsx-touch-audit';
import { SIGN_IN_INTRO_FULL, SIGN_IN_INTRO_SHORT, signInIntro } from './sign-in-intro';

/**
 * THE LARGEST TEXT SIZES, READ AS SOURCE (docket N112 to N115 and N119, from
 * the T13 phone walk of 2026-12-11).
 *
 * At the accessibility text sizes (shouldStackRow, the app's one switch for
 * "the row no longer fits") a list row that kept its chip, toggle or count
 * beside the name gave the name a column about one letter wide; two sheets
 * and two screens had content taller than the window and nothing that
 * scrolled; sign-in began with a 622 pt paragraph. The phone suite has no
 * renderer, so these read the source for the shape the fix gave each one; the
 * simulator walk (n112-n119 shots in the PR) proves the pixels.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => readSource(path.join(MOBILE_ROOT, file));
/** Source with comments removed, so a comment can never satisfy a pin. */
const code = (file: string) =>
  read(file)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('N112: list rows stack the trailing chip, toggle or count under the name at the AX sizes', () => {
  const ROWS = [
    'src/screens/locations.tsx',
    'src/screens/categories.tsx',
    'app/(drawer)/customers.tsx',
    'app/(drawer)/recurring-pos.tsx',
    'app/(drawer)/admin/users.tsx',
    'app/(drawer)/admin/vendor-mappings.tsx',
    'app/(drawer)/settings/change-email.tsx',
  ];
  for (const file of ROWS) {
    it(`${file} reads the live text size and has a stacked branch`, () => {
      const src = code(file);
      expect(src).toMatch(
        /shouldStackRow\s*\(\s*(?:useWindowDimensions\(\)\.fontScale|fontScale)\s*\)/,
      );
      expect(src).toMatch(
        /import\s*\{[^}]*shouldStackRow[^}]*\}\s*from\s*'@\/lib\/dynamic-type-layout'/,
      );
      expect(src).toMatch(/useWindowDimensions/);
      // The beside branch and the under-the-name branch both exist.
      expect(src).toMatch(/!stacked/);
      expect(src).toMatch(/\bstacked\s*(?:&&|\?)/);
    });
  }

  it('the two rows that cut the name to one line let it wrap once stacked', () => {
    for (const file of ['app/(drawer)/customers.tsx', 'app/(drawer)/recurring-pos.tsx']) {
      const src = code(file);
      expect(src).toMatch(/numberOfLines=\{stacked \? undefined : 1\}/);
      expect(src).not.toMatch(/numberOfLines=\{1\}/);
    }
  });

  it('the vendor mapping row lets its code, arrow and SKU wrap instead of clipping the SKU', () => {
    expect(code('app/(drawer)/admin/vendor-mappings.tsx')).toMatch(/flexWrap:\s*'wrap'/);
  });

  it('the stacking switch is the shared one (past 1.4x), not a new threshold', () => {
    expect(shouldStackRow(1.35)).toBe(false);
    expect(shouldStackRow(1.643)).toBe(true);
  });
});

describe('N113: the Release and Reassign sheets scroll, the buttons stay pinned', () => {
  const SHEETS: [string, string][] = [
    ['src/components/cycle-count-release-sheet.tsx', 'Release this cycle count?'],
    ['src/components/cycle-count-reassign-sheet.tsx', 'Reassign this count'],
  ];
  for (const [file, heading] of SHEETS) {
    it(`${file}: heading, body and choices are in one ScrollView; Cancel and the commit button are not`, () => {
      const sf = parseTsx(read(file), file);
      let scrollViews = 0;
      let headingInScroll = false;
      let cancelInScroll: boolean | null = null;
      walkJsx(sf, (el, ancestors) => {
        const tag = tagOf(el, sf);
        if (tag === 'ScrollView') scrollViews += 1;
        const inScroll = ancestors.some((a) => tagOf(a, sf) === 'ScrollView');
        if (tag === 'Text' && ts.isJsxElement(el)) {
          const text = el.children
            .map((ch) => (ts.isJsxText(ch) ? ch.text.replace(/\s+/g, ' ').trim() : ''))
            .join('')
            .trim();
          if (text === heading) headingInScroll = inScroll;
          if (text === 'Cancel') cancelInScroll = inScroll;
        }
      });
      expect(headingInScroll).toBe(true);
      expect(cancelInScroll).toBe(false);
      // One scroller: a list capped at 220/200 pt nested in it was a second one.
      expect(scrollViews).toBe(1);
      // Past the shared switch Cancel and the commit button each take the sheet's width.
      expect(code(file)).toMatch(/shouldStackRow\(useWindowDimensions\(\)\.fontScale\)/);
      expect(code(file)).toMatch(/stacked && styles\.actionsStacked/);
    });
  }
});

describe('N113: keyboard-up on the two sheets (review of #1088)', () => {
  const RELEASE = 'src/components/cycle-count-release-sheet.tsx';
  const REASSIGN = 'src/components/cycle-count-reassign-sheet.tsx';
  for (const file of [RELEASE, REASSIGN]) {
    it(`${file}: scrolls to the end when the keyboard shows, so the typed-in box is in view`, () => {
      const src = code(file);
      expect(src).toContain("Keyboard.addListener('keyboardDidShow'");
      expect(src).toContain('scrollToEnd');
      expect(src).toContain('ref={scrollRef}');
    });
  }
  it('Reassign: the Reason box is in the scroller only at the AX sizes, pinned above the buttons otherwise', () => {
    const src = code(REASSIGN);
    const scrollEnd = src.indexOf('</ScrollView>');
    expect(scrollEnd).toBeGreaterThan(0);
    const inside = src.indexOf('{stacked ? reasonBox : null}');
    const after = src.indexOf('{stacked ? null : reasonBox}');
    expect(inside).toBeGreaterThan(0);
    expect(inside).toBeLessThan(scrollEnd);
    expect(after).toBeGreaterThan(scrollEnd);
  });
});

describe('N114: the Bundles header wraps Back and Refresh at the AX sizes', () => {
  it('reads the live text size and lets the Back / Refresh row wrap', () => {
    const src = code('app/bundles/index.tsx');
    expect(src).toMatch(/shouldStackRow\s*\(/);
    expect(src).toMatch(/flexWrap:\s*'wrap'/);
  });
});

describe('N115: Integrations "No access." scrolls', () => {
  it('EmptyState sits in a ScrollView whose content grows to centre when short', () => {
    const src = code('app/(drawer)/settings/integrations.tsx');
    const m = src.match(/function EmptyState[\s\S]*?\n}\n/);
    expect(m).not.toBeNull();
    expect(m![0]).toMatch(/<ScrollView/);
    expect(m![0]).toMatch(/contentContainerStyle=\{styles\.centerScroll\}/);
    expect(src).toMatch(/centerScroll:\s*\{\s*flexGrow:\s*1/);
  });
});

describe('N119: sign-in leaves room for the form at the largest text', () => {
  it('keeps the full sentence at ordinary sizes, so the default layout is unchanged', () => {
    expect(signInIntro(1)).toBe(SIGN_IN_INTRO_FULL);
    expect(signInIntro(1.35)).toBe(SIGN_IN_INTRO_FULL);
    expect(signInIntro(null)).toBe(SIGN_IN_INTRO_FULL);
    expect(SIGN_IN_INTRO_FULL).toBe(
      "Pick up where you left off. Counts, cycle audits, and pending POs sync as soon as you're back online.",
    );
  });
  it('is one short line at the accessibility sizes', () => {
    expect(signInIntro(1.643)).toBe(SIGN_IN_INTRO_SHORT);
    expect(signInIntro(3.1)).toBe(SIGN_IN_INTRO_SHORT);
    expect(SIGN_IN_INTRO_SHORT.length).toBeLessThan(SIGN_IN_INTRO_FULL.length / 3);
    expect(SIGN_IN_INTRO_SHORT).toBe('Pick up where you left off.');
  });
  it('the screen draws the sentence from signInIntro and leaves its auth code alone', () => {
    const src = code('app/(auth)/sign-in.tsx');
    expect(src).toMatch(/signInIntro\(/);
    expect(src).not.toMatch(/Pick up where you left off/);
  });
});
