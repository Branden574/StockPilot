// @vitest-environment node
import { renderToBuffer } from '@react-pdf/renderer';
import { describe, expect, it, vi } from 'vitest';

// The render cap (PDF_MAX_LINES, one part) is lifted so these tests can build
// sheets far past a part: the collapse N84 fixed came from a table taller than
// 2^16 pt, which the real cap keeps most sheets under.
vi.mock('./count-sheet-cap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./count-sheet-cap')>()),
  capCountSheetLines: (lines: readonly unknown[]) => ({ lines, banner: null }),
}));

import { countSheetMinPages, pdfPageCount } from './count-sheet-pages';
import { CycleCountSheetPdf, type CycleCountPdfLine } from './cycle-count';

/**
 * N84. react-pdf (paginate 1.0.1, columnOf/isWrapped) turns a column into one
 * unbreakable block when a child's top is more than 0.001 pt above the end of
 * the one before it. Yoga's 32-bit positions go wrong by more than that once a
 * parent is taller than 2^16 pt, so a table of about 2,900 ordinary rows
 * (3,300 here: the 2,925th row's top is 65,786 pt) landed whole on one page,
 * off the paper, with only a console warning. The rows are now in chunks of
 * CC_ROWS_PER_CHUNK, so no View is that tall. All names are made up.
 */

type PdfPage = { pageIndex: number; getTextContent: () => Promise<{ items: { str: string }[] }> };
type PdfParse = (
  data: Uint8Array,
  options: { pagerender: (page: PdfPage) => Promise<string> },
) => Promise<unknown>;

async function pagesOf(pdf: Buffer): Promise<string[][]> {
  const { default: parse } = (await import('pdf-parse/lib/pdf-parse.js')) as unknown as {
    default: PdfParse;
  };
  const pages: string[][] = [];
  await parse(new Uint8Array(pdf), {
    pagerender: async (page) => {
      const content = await page.getTextContent();
      pages[page.pageIndex] = content.items.map((i) => i.str.trim()).filter(Boolean);
      return '';
    },
  });
  return pages;
}

const sku = (n: number) => `LW-${String(n).padStart(5, '0')}`;

function rows(n: number): CycleCountPdfLine[] {
  return Array.from({ length: n }, (_, i) => ({
    sku: sku(i + 1),
    name:
      i % 17 === 0
        ? `Brightwater classroom science kit with sample jars ${i + 1}`
        : `Lab Widget ${i + 1}`,
    unitOfMeasure: 'each',
    location: 'Rack 3-A',
    expectedQuantity: 77_777,
  }));
}

function sheet(lines: CycleCountPdfLine[], status = 'in_progress') {
  return renderToBuffer(
    <CycleCountSheetPdf
      cycle={{
        id: 'cc-1',
        countNumber: 7,
        warehouseId: 'w-1',
        scope: 'warehouse',
        warehouseName: 'North Annex',
        notes: null,
        startedAt: '2026-11-03T16:00:00Z',
        status,
      }}
      lines={lines}
      org={{ name: 'Brightwater Learning Co', logoUrl: null }}
    />,
  );
}

describe('a table taller than 2^16 pt keeps its rows on their own pages (N84)', () => {
  it('3,300 ordinary rows: every SKU once and in order, about 30 a page, the footer on every page', async () => {
    const pdf = await sheet(rows(3_300));
    const pages = await pagesOf(pdf);
    expect(pages.length).toBe(pdfPageCount(pdf));
    expect(pages.length).toBeGreaterThanOrEqual(countSheetMinPages(3_300));
    expect(pages.length).toBeGreaterThan(100);
    const skus = pages.flat().filter((s) => /^LW-\d{5}$/.test(s));
    expect(skus).toEqual(Array.from({ length: 3_300 }, (_, i) => sku(i + 1)));
    for (const [i, p] of pages.entries()) {
      const onPage = p.filter((s) => /^LW-\d{5}$/.test(s)).length;
      expect(onPage, `page ${i + 1}`).toBeLessThan(40);
      expect(p, `page ${i + 1}`).toContain(`Page ${i + 1} of ${pages.length}`);
    }
  }, 240_000);

  it('the same in product-group blocks (group and subtotal rows add height)', async () => {
    const lines = rows(3_000).map((l, i) => ({
      ...l,
      groupId: `g-${Math.floor(i / 50)}`,
      groupName: `Group ${String(Math.floor(i / 50)).padStart(2, '0')}`,
    }));
    const pdf = await sheet(lines);
    const pages = await pagesOf(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(countSheetMinPages(3_000));
    const skus = pages.flat().filter((s) => /^LW-\d{5}$/.test(s));
    expect(skus).toEqual(Array.from({ length: 3_000 }, (_, i) => sku(i + 1)));
  }, 240_000);

  it('a variance report of 3,300 rows too', async () => {
    const lines = rows(3_300).map((l, i) => ({ ...l, countedQuantity: i % 5 }));
    const pdf = await sheet(lines, 'completed');
    const pages = await pagesOf(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(countSheetMinPages(3_300));
    const skus = pages.flat().filter((s) => /^LW-\d{5}$/.test(s));
    expect(skus).toHaveLength(3_300);
  }, 240_000);
});
