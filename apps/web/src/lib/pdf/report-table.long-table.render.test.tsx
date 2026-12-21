// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { renderToBuffer } from '@react-pdf/renderer';
import { describe, expect, it } from 'vitest';

import { REPORT_PDF_SECTIONS } from './report-configs';
import {
  REPORT_ROWS_PER_CHUNK,
  reportRowChunks,
  ReportTablePdf,
  type ReportRow,
} from './report-table';

/**
 * The shared report table (every /api/reports/[slug]/pdf report) took time
 * that grew with the square of its rows: react-pdf's default pagination lays
 * every remaining row out again for each new page (4,000 rows: about 100 to
 * 120 s on a laptop, against a 60 s route limit). The page now uses a page
 * layout (react-pdf pagination that measures each row once, as the count sheet
 * does since N63) and puts its rows in short chunks (as N84 does): a View
 * taller than 2^16 pt makes react-pdf put the whole table on one page, off the
 * paper. All names are made up.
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

// A 1 x 1 PNG, as the route hands over a photo: bytes in a data: URI.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const sku = (n: number) => `LW-${String(n).padStart(5, '0')}`;

function shrinkageRows(n: number): ReportRow[] {
  return Array.from({ length: n }, (_, i) => ({
    imageUrl: PNG,
    cells: {
      when: 'Dec 1, 2026',
      sku: sku(i + 1),
      item: `Lab Widget number ${i + 1}`,
      units: String(-((i % 9) + 1)),
      unit: '$3.50',
      cost: '$7.00',
      reason: i % 3 ? 'Damaged' : 'Expired',
      notes: i % 4 ? '—' : 'Found broken on the rack',
    },
  }));
}

async function render(rows: ReportRow[]) {
  return renderToBuffer(
    <ReportTablePdf
      orgName="Brightwater Learning Co"
      orgLogoUrl={null}
      timeZone="America/Los_Angeles"
      title="Shrinkage"
      subtitle="Last 90 days"
      sections={[{ ...REPORT_PDF_SECTIONS['shrinkage']![0]!, rows }]}
      footerNote="made up"
    />,
  );
}

describe('report table render time', () => {
  it('uses a page layout (react-pdf pagination that measures each row once)', () => {
    const src = readFileSync(join(__dirname, 'report-table.tsx'), 'utf8');
    expect(src).toMatch(/<Page[\s\S]*?\blayout=\{/);
  });

  it('cuts rows into chunks of REPORT_ROWS_PER_CHUNK with their offsets, and keeps every row once', () => {
    const rows = shrinkageRows(2 * REPORT_ROWS_PER_CHUNK + 3);
    const chunks = reportRowChunks(rows);
    expect(chunks.map((c) => c.rows.length)).toEqual([
      REPORT_ROWS_PER_CHUNK,
      REPORT_ROWS_PER_CHUNK,
      3,
    ]);
    expect(chunks.map((c) => c.start)).toEqual([0, REPORT_ROWS_PER_CHUNK, 2 * REPORT_ROWS_PER_CHUNK]);
    expect(chunks.flatMap((c) => c.rows)).toEqual(rows);
    expect(reportRowChunks([])).toEqual([]);
  });

  it(
    '4,000 rows (a table about 122,000 pt tall, past 2^16) print every SKU once, in order, on a plausible number of pages, in well under the old time',
    async () => {
      // A flat table of 4,000 rows (30.5 pt each) collapsed onto 3 pages with
      // a layout and no chunks (N84). A correct report is about 16 rows a
      // page. The old pagination took about 100 s for this many rows; now
      // about 8 s.
      const t = Date.now();
      const pdf = await render(shrinkageRows(4_000));
      expect(Date.now() - t).toBeLessThan(30_000);
      const pages = await pagesOf(pdf);
      expect(pages.length).toBeGreaterThan(4_000 / 25);
      const skus = pages.flat().filter((s) => /^LW-\d{5}$/.test(s));
      expect(skus).toEqual(Array.from({ length: 4_000 }, (_, i) => sku(i + 1)));
      // The header and the footer note print once each.
      expect(pages.flat().filter((s) => s === 'made up')).toHaveLength(1);
      expect(pages[0]).toContain('SKU');
    },
    240_000,
  );
});
