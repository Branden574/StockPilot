// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { renderToBuffer } from '@react-pdf/renderer';
import { describe, expect, it } from 'vitest';

import { CC_DESCRIPTION_MAX_CHARS, CycleCountSheetPdf, type CycleCountPdfLine } from './cycle-count';

/**
 * N63: the count sheet's render time grew with the square of its row count
 * (react-pdf's default pagination lays every remaining row out again for each
 * new page: 800 rows about 4 s, 1,600 about 15 s, 3,200 about 55 s). The sheet
 * now uses a page layout, which puts it on react-pdf's pagination that
 * measures the rows once. These tests pin that, and check that a long sheet
 * still prints every row once, the table header and the footer on every
 * page. All names are made up.
 */

type PdfTextItem = { str: string };
type PdfPage = { pageIndex: number; getTextContent: () => Promise<{ items: PdfTextItem[] }> };
type PdfParse = (
  data: Uint8Array,
  options: { pagerender: (page: PdfPage) => Promise<string> },
) => Promise<{ numpages: number }>;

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
    name: i % 17 === 0 ? `Brightwater classroom science kit with sample jars ${i + 1}` : `Lab Widget ${i + 1}`,
    unitOfMeasure: 'each',
    location: 'Rack 3-A',
    // Not a number a row can be numbered, so row numbers below are row numbers.
    expectedQuantity: 77_777,
  }));
}

async function render(n: number) {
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
        status: 'in_progress',
      }}
      lines={rows(n)}
      org={{ name: 'Brightwater Learning Co', logoUrl: null }}
    />,
  );
}

describe('count sheet render time (N63)', () => {
  it('uses a page layout (react-pdf pagination that measures each row once)', () => {
    const src = readFileSync(join(__dirname, 'cycle-count.tsx'), 'utf8');
    expect(src).toMatch(/<Page[\s\S]*?\blayout=\{/);
    // A `fixed` footer is not drawn on later pages under that pagination;
    // the footer must be in the layout.
    expect(src).not.toMatch(/style=\{pdfStyles\.footer\}\s+fixed/);
  });

  it(
    'renders 3,000 rows in well under the old time',
    async () => {
      // Before N63 this took about 55 s on a developer Mac; now about 3 s.
      // The bound leaves room for a busy machine.
      const t = Date.now();
      await render(3_000);
      expect(Date.now() - t).toBeLessThan(25_000);
    },
    120_000,
  );

  it(
    'a 1,000-row sheet prints every row once, and the header and footer on every page',
    async () => {
      const pages = await pagesOf(await render(1_000));
      expect(pages.length).toBeGreaterThan(30);
      const skus = pages.flat().filter((s) => /^LW-\d{5}$/.test(s));
      expect(skus).toEqual(Array.from({ length: 1_000 }, (_, i) => sku(i + 1)));
      pages.forEach((p, i) => {
        expect(p, `page ${i + 1}`).toContain('SKU');
        expect(p, `page ${i + 1}`).toContain(`Page ${i + 1} of ${pages.length}`);
        expect(p.join(' '), `page ${i + 1}`).toContain('Cycle count sheet · Print and count by hand');
      });
    },
    120_000,
  );

  it(
    'a 5,000-character description prints up to the cap, and every page keeps its header and footer',
    async () => {
      // Made-up words, each numbered so any lost word shows.
      const words = Array.from({ length: 1_000 }, (_, i) => `w${String(i).padStart(3, '0')}`);
      const long = words.join(' ').slice(0, 5_000);
      expect(long.length).toBe(4_999);
      const lines = rows(120);
      lines[29] = { ...lines[29]!, name: long };
      const pdf = await renderToBuffer(
        <CycleCountSheetPdf
          cycle={{
            id: 'cc-1',
            countNumber: 7,
            warehouseId: 'w-1',
            scope: 'warehouse',
            warehouseName: 'North Annex',
            notes: null,
            startedAt: '2026-11-03T16:00:00Z',
            status: 'in_progress',
          }}
          lines={lines}
          org={{ name: 'Brightwater Learning Co', logoUrl: null }}
        />,
      );
      const pages = await pagesOf(pdf);
      // Every row still prints once, in order.
      const skus = pages.flat().filter((s) => /^LW-\d{5}$/.test(s));
      expect(skus).toEqual(Array.from({ length: 120 }, (_, i) => sku(i + 1)));
      // The description prints exactly up to the cap: its first 499
      // characters, whole, then "…"; nothing before the cut is lost.
      // pdf.js reads the ellipsis glyph back as three dots.
      const printed = pages.flat().join(' ').replace(/\s+/g, ' ').replace(/\.\.\./g, '…');
      const kept = Array.from(long).slice(0, CC_DESCRIPTION_MAX_CHARS - 1).join('').trimEnd();
      expect(printed).toContain(`${kept}…`);
      for (const w of kept.split(' ')) expect(printed).toContain(w);
      expect(printed).not.toContain(words[200]);
      // The header and footer are on every page, the last included.
      pages.forEach((p, i) => {
        expect(p, `page ${i + 1}`).toContain('SKU');
        expect(p, `page ${i + 1}`).toContain(`Page ${i + 1} of ${pages.length}`);
      });
    },
    120_000,
  );
});

