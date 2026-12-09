// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { cssRules } from './glass-css';

/**
 * N55: in Liquid Glass the Book Order Totals books table sits in the main
 * column beside the side column (from 1101 px), which is narrower than
 * Classic's single column. Its cells keep their Classic 12 px side padding
 * there, and at 1280 px the table came out 11 px wider than its scroll box,
 * cutting off the Actions column. Glass tightens the cell side padding in
 * that two-column layout only; Classic is untouched (the rule is glass-scoped).
 */
describe('Book Order Totals table fits its column in Liquid Glass (N55)', () => {
  const rules = cssRules('pages/reports.css');
  const fit = rules.filter(
    (r) =>
      r.decls['padding-inline'] !== undefined &&
      r.selectors.some(
        (s) =>
          s.includes("[data-glass-role='bot-table']") &&
          s.includes("[data-glass='table']") &&
          /\b(th|td)\b/u.test(s),
      ),
  );

  it('tightens cell side padding in the table, from 1101 px only', () => {
    expect(fit.length).toBeGreaterThan(0);
    for (const r of fit) {
      expect(r.media).toEqual(['(min-width: 1101px)']);
      expect(r.decls['padding-inline']).toBe('8px');
      for (const s of r.selectors) {
        expect(s.startsWith(":root[data-appearance='liquid-glass']")).toBe(true);
      }
    }
  });

  it('keeps the first and last cell edges at Classic roomy sizes', () => {
    const edges = rules.filter(
      (r) =>
        r.media.join() === '(min-width: 1101px)' &&
        r.selectors.some(
          (s) => s.includes("[data-glass-role='bot-table']") && /:(first|last)-child/u.test(s),
        ),
    );
    const props = edges.flatMap((r) => Object.keys(r.decls));
    expect(props).toEqual(expect.arrayContaining(['padding-left', 'padding-right']));
  });
});

describe('PO import review table fits its card in Liquid Glass (N55)', () => {
  const rules = cssRules('pages/po.css').filter((r) =>
    r.selectors.some(
      (s) => s.includes("[data-glass-view='po-import']") && s.includes("[data-glass='table']"),
    ),
  );

  it('tightens cell side padding and keeps the edge cells at 16 px, glass-scoped', () => {
    const side = rules.find((r) => r.decls['padding-inline'] !== undefined);
    expect(side?.decls['padding-inline']).toBe('8px');
    expect(rules.some((r) => r.decls['padding-left'] === '16px')).toBe(true);
    expect(rules.some((r) => r.decls['padding-right'] === '16px')).toBe(true);
    for (const r of rules) {
      for (const s of r.selectors) {
        expect(s.startsWith(":root[data-appearance='liquid-glass']")).toBe(true);
      }
    }
  });
});
