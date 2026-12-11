// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildLabelPrintHtml } from './label-print-document';
import { TEMPLATES, type Template } from './label-templates';

// N109 in real Chrome: the item page's Print barcode window, printed to a PDF with the page's own @page rule and the
// paper's size (Chrome's Margins: Default, Scale 100), must put a one-label print on an Avery size at the sheet's first
// label position (top and side margin from the template), and a roll at the paper's corner. The label box is painted
// black and its content hidden, then found in a 300 dpi raster. Skipped where there is no Chrome or no pdftoppm (the
// production-build measurements in the PR are the main proof).
const CHROME =
  process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PDFTOPPM = [
  '/opt/homebrew/bin/pdftoppm',
  '/usr/local/bin/pdftoppm',
  '/usr/bin/pdftoppm',
].find((p) => existsSync(p));
const DPI = 300;

/** The black box's left, top, width and height in inches, read from page 1 of the PDF. */
function blackBox(pdf: string, dir: string): { left: number; top: number; w: number; h: number } {
  const stem = join(dir, 'p');
  execFileSync(PDFTOPPM as string, ['-gray', '-r', String(DPI), '-f', '1', '-l', '1', pdf, stem]);
  const pgm = readFileSync(`${stem}-1.pgm`);
  // P5 <w> <h> 255 <bytes>
  const head = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(
    pgm.subarray(0, 40).toString('latin1'),
  ) as RegExpExecArray;
  const width = Number(head[1]);
  const height = Number(head[2]);
  const px = pgm.subarray(head[0].length);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (px[y * width + x]! < 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    left: minX / DPI,
    top: minY / DPI,
    w: (maxX - minX + 1) / DPI,
    h: (maxY - minY + 1) / DPI,
  };
}

async function printToPdf(html: string, dir: string, name: string): Promise<string> {
  // Only the label box matters: paint it, drop the content and the script (it asks to print on load).
  const probe = html
    .replace(/<script>[\s\S]*<\/script>/, '')
    .replace('</style>', '.lbl{background:#000 !important}.inner{display:none !important}</style>');
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const p = await browser.newPage();
    await p.setContent(probe);
    await p.emulateMedia({ media: 'print' });
    const file = join(dir, `${name}.pdf`);
    // No margin option: the page's own @page margin applies, as in the print dialog at Margins: Default.
    await p.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
    writeFileSync(join(dir, `${name}.html`), probe);
    return file;
  } finally {
    await browser.close();
  }
}

const run = existsSync(CHROME) && PDFTOPPM !== undefined;

describe('Print barcode on an Avery size lands on the first label of the sheet (real Chrome)', () => {
  for (const key of ['small', 'medium', 'large'] as const) {
    it.skipIf(!run)(
      `${key}: the label starts at the template's top and side margin on Letter`,
      async () => {
        const t = TEMPLATES[key as Template];
        const dir = mkdtempSync(join(tmpdir(), 'n109-'));
        const html = buildLabelPrintHtml({
          widthIn: t.widthIn,
          heightIn: t.heightIn,
          pageSize: t.pageSize,
          rotate: false,
          topIn: t.topIn,
          sideIn: t.sideIn,
        });
        const pdf = await printToPdf(html, dir, key);
        expect(execFileSync('pdfinfo', [pdf], { encoding: 'utf8' })).toMatch(/Pages:\s+1\b/);
        const b = blackBox(pdf, dir);
        expect(b.left).toBeCloseTo(t.sideIn, 2);
        expect(b.top).toBeCloseTo(t.topIn, 2);
        expect(b.w).toBeCloseTo(t.widthIn, 2);
        expect(b.h).toBeCloseTo(t.heightIn, 2);
      },
      60000,
    );
  }

  it.skipIf(!run)(
    'a roll keeps the paper corner: no margin at all',
    async () => {
      const t = TEMPLATES['thermal-50x30'];
      const dir = mkdtempSync(join(tmpdir(), 'n109-'));
      const html = buildLabelPrintHtml({
        widthIn: t.widthIn,
        heightIn: t.heightIn,
        pageSize: t.pageSize,
        rotate: false,
        topIn: t.topIn,
        sideIn: t.sideIn,
      });
      const b = blackBox(await printToPdf(html, dir, 'roll'), dir);
      expect(b.left).toBeCloseTo(0, 2);
      expect(b.top).toBeCloseTo(0, 2);
      expect(b.w).toBeCloseTo(t.widthIn, 2);
      expect(b.h).toBeCloseTo(t.heightIn, 2);
    },
    60000,
  );
});
