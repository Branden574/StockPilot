// @vitest-environment node
import { renderToBuffer } from '@react-pdf/renderer';
import { describe, expect, it } from 'vitest';

import { PDF_MAX_LINES } from './count-sheet-cap';
import { countSheetPart, orderCountSheetLines } from './count-sheet-parts';
import { CycleCountSheetPdf, type CycleCountPdfLine, type CycleCountSheetPart } from './cycle-count';

/**
 * F14 (design section 7): the sheet names its filter, its assignee and its
 * line total, prints the time it was made on every page, and a count over
 * 1,000 lines prints in numbered parts whose row numbers run on from part to
 * part. These tests render the real component and read the printed text back
 * through pdf-parse's bundled pdf.js. All names are made up.
 */

type PdfTextItem = { str: string; transform: number[] };
type PdfPage = { pageIndex: number; getTextContent: () => Promise<{ items: PdfTextItem[] }> };
type PdfParse = (
  data: Uint8Array,
  options: { pagerender: (page: PdfPage) => Promise<string> },
) => Promise<{ numpages: number }>;

interface Printed {
  pages: number;
  /** Each page's text, items joined by a space, runs of white space folded. */
  pageText: string[];
  /** Every printed item, trimmed, with its page. */
  items: Array<{ str: string; page: number; x: number }>;
}

async function printed(pdf: Buffer): Promise<Printed> {
  const { default: parse } = (await import('pdf-parse/lib/pdf-parse.js')) as unknown as {
    default: PdfParse;
  };
  const pageItems: string[][] = [];
  const items: Printed['items'] = [];
  const parsed = await parse(new Uint8Array(pdf), {
    pagerender: async (page) => {
      const content = await page.getTextContent();
      const strs: string[] = [];
      for (const item of content.items) {
        if (!item.str.trim()) continue;
        strs.push(item.str);
        items.push({ str: item.str.trim(), page: page.pageIndex + 1, x: item.transform[4]! });
      }
      pageItems[page.pageIndex] = strs;
      return '';
    },
  });
  return {
    pages: parsed.numpages,
    pageText: pageItems.map((s) => s.join(' ').replace(/\s+/g, ' ')),
    items,
  };
}

const MADE_AT = '2026-12-09T22:15:00Z';
const MADE_LABEL = 'Made Dec 9, 2026, 2:15 PM PST';

function line(i: number, over: Partial<CycleCountPdfLine> = {}): CycleCountPdfLine {
  return {
    lineId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    sku: `LW-${String(i).padStart(5, '0')}`,
    name: `Lab Widget ${i}`,
    unitOfMeasure: 'each',
    location: 'Rack 3-A',
    expectedQuantity: 2,
    countedQuantity: null,
    ...over,
  };
}

async function render(
  lines: CycleCountPdfLine[],
  extra: {
    filterLabel?: string | null;
    assigneeName?: string | null;
    assigned?: boolean;
    part?: CycleCountSheetPart | null;
    status?: string;
  } = {},
) {
  const pdf = await renderToBuffer(
    <CycleCountSheetPdf
      cycle={{
        id: 'cc-1',
        countNumber: 123,
        warehouseId: 'w-1',
        scope: 'selection',
        warehouseName: 'F14 Warehouse A',
        notes: null,
        startedAt: '2026-12-09T16:00:00Z',
        status: extra.status ?? 'in_progress',
        timeZone: 'America/Los_Angeles',
        filterLabel: extra.filterLabel ?? null,
        assigned: extra.assigned ?? extra.assigneeName != null,
        assigneeName: extra.assigneeName ?? null,
        generatedAt: MADE_AT,
      }}
      lines={lines}
      part={extra.part ?? null}
      org={{ name: 'Brightwater Learning Co', logoUrl: null }}
    />,
  );
  return printed(pdf);
}

describe('count sheet header: filter, assignee, line total, made time', () => {
  it('a filtered, assigned count names all of them', async () => {
    const out = await render([line(1), line(2), line(3)], {
      filterLabel: 'F14 Warehouse A · Books only · Under 10 units at start',
      assigneeName: 'Dana Reyes',
    });
    const page1 = out.pageText[0]!;
    expect(page1).toContain('Filters: F14 Warehouse A · Books only · Under 10 units at start');
    expect(page1).toContain('Assigned to: Dana Reyes');
    expect(page1).toContain('Lines: 3');
    expect(page1).toContain(MADE_LABEL);
    expect(page1).not.toContain('This count prints in');
  });

  it('an unassigned count without a filter says Unassigned and prints no Filters line', async () => {
    const out = await render([line(1)]);
    expect(out.pageText[0]).toContain('Assigned to: Unassigned');
    expect(out.pageText[0]).not.toContain('Filters:');
    expect(out.pageText[0]).toContain('Lines: 1');
  });

  it('the variance report carries the same header lines', async () => {
    const out = await render([line(1, { countedQuantity: 1 })], {
      status: 'completed',
      filterLabel: 'F14 Warehouse A · Items only · Any quantity',
      assigneeName: 'Dana Reyes',
    });
    expect(out.pageText[0]).toContain('Filters: F14 Warehouse A · Items only · Any quantity');
    expect(out.pageText[0]).toContain('Assigned to: Dana Reyes');
    expect(out.pageText[0]).toContain('Lines: 1');
  });

  it('prints the made time on every page', async () => {
    const out = await render(Array.from({ length: 80 }, (_, i) => line(i + 1)));
    expect(out.pages).toBeGreaterThan(1);
    for (const text of out.pageText) expect(text).toContain(MADE_LABEL);
  });
});

describe('count sheet parts at the 1,000 boundary (full size)', () => {
  const total = PDF_MAX_LINES + 1;
  const ordered = orderCountSheetLines(
    Array.from({ length: total }, (_, i) => line(i + 1)),
    'count_sheet',
  );
  const skusOf = (out: Printed) => out.items.filter((i) => /^LW-\d{5}$/.test(i.str)).map((i) => i.str);
  const sku = (n: number) => `LW-${String(n).padStart(5, '0')}`;

  it(
    'part 1 of 2 of a 1,001-line count: lines 1 to 1,000 in order, the banner, not line 1,001',
    async () => {
      const p = countSheetPart(ordered, 1)!;
      expect(p.lines).toHaveLength(PDF_MAX_LINES);
      const out = await render(p.lines, { part: p });
      const page1 = out.pageText[0]!;
      expect(page1).toContain('Lines: 1,001 · Part 1 of 2 (lines 1 to 1,000)');
      expect(page1).toContain(
        'This count prints in 2 parts. This is part 1 (lines 1 to 1,000). Print part 2 as well, at the same time.',
      );
      expect(skusOf(out)).toEqual(Array.from({ length: PDF_MAX_LINES }, (_, i) => sku(i + 1)));
      expect(out.items.some((i) => i.str === '1000')).toBe(true);
      for (const text of out.pageText) expect(text).toContain(MADE_LABEL);
    },
    180_000,
  );

  it('part 2 of 2 of a 1,001-line count: only line 1,001, numbered 1001, with the banner', async () => {
    const p = countSheetPart(ordered, 2)!;
    expect(p.lines).toHaveLength(1);
    const out = await render(p.lines, { part: p });
    const text = out.pageText.join(' ');
    expect(text).toContain('Lines: 1,001 · Part 2 of 2 (line 1,001)');
    expect(text).toContain(
      'This count prints in 2 parts. This is part 2 (line 1,001). Print part 1 as well, at the same time.',
    );
    expect(skusOf(out)).toEqual([sku(1001)]);
    expect(out.items.some((i) => i.str === '1001')).toBe(true);
    expect(text).toContain(MADE_LABEL);
  });

  it(
    'exactly 1,000 lines prints in one part: every line, no part label, no banner',
    async () => {
      const lines = ordered.slice(0, PDF_MAX_LINES);
      const one = countSheetPart(lines, 1)!;
      expect(one.parts).toBe(1);
      const out = await render(one.lines, { part: one });
      expect(out.pageText[0]).toContain('Lines: 1,000');
      expect(out.pageText[0]).not.toContain('Part 1 of');
      expect(out.pageText.join(' ')).not.toContain('This count prints in');
      expect(skusOf(out)).toHaveLength(PDF_MAX_LINES);
    },
    180_000,
  );
});

describe('group blocks split across parts', () => {
  it('a block that continues into another part subtotals as "Subtotal (this part)"', async () => {
    const grouped = Array.from({ length: 4 }, (_, i) =>
      line(i + 1, { groupId: 'g1', groupName: 'Apex Runner', unitOfMeasure: 'pair' }),
    );
    const ordered = orderCountSheetLines(grouped, 'count_sheet');
    const p = countSheetPart(ordered, 1, 3)!;
    const out = await render(p.lines, { part: p });
    expect(out.pageText[0]).toContain('Subtotal (this part) · pair');
    const last = countSheetPart(ordered, 2, 3)!;
    const out2 = await render(last.lines, { part: last });
    expect(out2.pageText[0]).toContain('Subtotal (this part) · pair');
    expect(out2.items.some((i) => i.str === '4')).toBe(true);
  });
});
