import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readSource } from './__fixtures__/jsx-touch-audit';
import { ROW_STACK_FONT_SCALE, countScanRowStacked } from './dynamic-type-layout';

/**
 * N158: Classic's count header draws the title column and the AI Scan / Scan
 * buttons in one row. At the largest text sizes, with AI Scan on, the two
 * buttons left the title 166pt on an iPhone SE, the count number wrapped to
 * three lines and the header grew by about 200pt, so Release and Reassign
 * opened below the first screen (SE) or under the Post bar (17 Pro). From the
 * first accessibility size up the buttons take their own row under the title,
 * as the newer look already draws them; every ordinary size keeps one row.
 */
describe('countScanRowStacked', () => {
  it('keeps one row at every ordinary size, including the largest (1.35)', () => {
    for (const fs of [0.82, 1, 1.12, 1.24, 1.35, ROW_STACK_FONT_SCALE])
      expect(countScanRowStacked(fs)).toBe(false);
  });
  it('puts the buttons on their own row from the first accessibility size up', () => {
    for (const fs of [1.64, 1.79, 2.14, 2.64, 3.12, 3.57])
      expect(countScanRowStacked(fs)).toBe(true);
  });
  it('a missing or invalid scale keeps the row as it was', () => {
    for (const fs of [NaN, 0, -1, Infinity, null, undefined])
      expect(countScanRowStacked(fs)).toBe(false);
  });
});

describe('count screen header row', () => {
  const code = readSource(path.join(__dirname, '../../app/cycle-count/[id].tsx'));
  it('stacks Classic only through countScanRowStacked, and not the newer look', () => {
    expect(code).toContain('const scanRowStacked = countScanRowStacked(fontScale);');
    expect(code).toContain('lg ? null : scanRowStacked && styles.headerRowStacked');
    expect(code).toContain('lg ? null : scanRowStacked && styles.scanRowStacked');
  });
  it('lets the title column size to its text when stacked (a flex: 1 child of a column collapses)', () => {
    expect(code).toContain('style={scanRowStacked ? undefined : { flex: 1 }}');
  });
  it('the newer look puts the reference on its own row under the Back circle and the sync capsule when its header scrolls', () => {
    expect(code).toContain(
      'const glassNavStacked = lg ? headerInScroll && scanRowStacked : false;',
    );
    expect(code).toMatch(
      /glassNavStacked \? \(\s*<View style=\{glassCountStyles\(lg\)\.navStacked\}>\s*<View style=\{glassCountStyles\(lg\)\.navStackedTop\}>\s*<IconChip[^>]*\/>\s*<SyncStatusBadge \/>\s*<\/View>\s*\{glassNavTitle\}/,
    );
  });
});
