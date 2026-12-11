import { describe, expect, it } from 'vitest';

import { TEMPLATES, type Template } from './label-templates';

// N104: the three sheet templates are named after Avery products, so they must be those sheets. The numbers are
// Avery's published templates (avery.com/templates/5160, /5163, /5164; the downloadable PDFs U-0087-01, U-0090-01
// and U-0091-01, measured: the label outlines, the first label's top and left edge, the pitch from one label to the
// next). Not checked on real stock.
//   5160  30 up  3 x 10  label 2 5/8 x 1      top 0.5   side 0.1875  across 2.75   down 1
//   5163  10 up  2 x 5   label 4 x 2          top 0.5   side 0.156   across 4.188  down 2
//   5164   6 up  2 x 3   label 4 x 3 1/3      top 0.5   side 0.156   across 4.188  down 3.333
const AVERY: Record<
  'small' | 'medium' | 'large',
  {
    cols: number;
    rows: number;
    w: number;
    h: number;
    top: number;
    side: number;
    across: number;
    down: number;
  }
> = {
  small: { cols: 3, rows: 10, w: 2.625, h: 1, top: 0.5, side: 0.1875, across: 2.75, down: 1 },
  medium: { cols: 2, rows: 5, w: 4, h: 2, top: 0.5, side: 0.156, across: 4.188, down: 2 },
  large: { cols: 2, rows: 3, w: 4, h: 3.333, top: 0.5, side: 0.156, across: 4.188, down: 3.333 },
};
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.0006);

describe('the Avery label sheet templates match the published sheets (N104)', () => {
  for (const key of Object.keys(AVERY) as Array<keyof typeof AVERY>) {
    const want = AVERY[key];
    it(`${key}: size, columns, margins and pitch`, () => {
      const t = TEMPLATES[key as Template];
      expect(t.kind).toBe('sheet');
      expect(t.pageSize).toBe('letter');
      expect(t.perRow).toBe(want.cols);
      expect(t.rowsPerPage).toBe(want.rows);
      near(t.widthIn, want.w);
      near(t.heightIn, want.h);
      near(t.topIn, want.top);
      near(t.sideIn, want.side);
      near(t.widthIn + t.columnGapIn, want.across);
      near(t.heightIn + t.rowGapIn, want.down);
    });

    it(`${key}: one sheet's worth fits one Letter page at true size`, () => {
      const t = TEMPLATES[key as Template];
      // Width: the left margin, the labels and the gaps between them stay inside 8.5 in, so the browser has nothing to shrink.
      expect(t.sideIn + t.perRow * t.widthIn + (t.perRow - 1) * t.columnGapIn).toBeLessThanOrEqual(
        8.5,
      );
      // Height: the top margin (the page's own) plus the rows stay inside 11 in.
      expect(
        t.topIn + t.rowsPerPage * t.heightIn + (t.rowsPerPage - 1) * t.rowGapIn,
      ).toBeLessThanOrEqual(11);
    });
  }

  it('the labels of the three sheets name the sizes of the products', () => {
    expect(TEMPLATES.small.label).toContain('5160');
    expect(TEMPLATES.medium.label).toContain('5163');
    expect(TEMPLATES.large.label).toContain('5164');
  });

  it('the roll templates, which are not Avery products, are as they were', () => {
    for (const k of ['thermal-40x30', 'thermal-50x30', 'thermal-50x80'] as const) {
      const t = TEMPLATES[k];
      expect(t.kind).toBe('thermal');
      expect(t.perRow).toBe(1);
      expect(t.columnGapIn).toBe(0);
      expect(t.rowGapIn).toBe(0);
      expect(t.topIn).toBe(0);
      expect(t.sideIn).toBe(0);
    }
    near(TEMPLATES['thermal-40x30'].widthIn, 40 / 25.4);
    near(TEMPLATES['thermal-50x80'].heightIn, 80 / 25.4);
    expect(TEMPLATES['thermal-50x30'].pageSize).toBe('50mm 30mm');
  });
});
