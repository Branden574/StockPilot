import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * AN EXPORT LINK CARRIES NO `download` ATTRIBUTE.
 *
 * The export routes answer with `Content-Disposition: attachment`, so a served
 * file downloads without it. With the attribute, a browser sends the request
 * as a download and treats a refusal (409, the sentence from
 * lib/page-organization/header.ts) as a failed download: the person sees the
 * browser's own failure entry, not the sentence. Without it, the sentence is
 * shown in the tab, as for the report links.
 *
 * The files below hold an anchor to an /api export route. (The barcode dialog
 * keeps its attribute on purpose: its link points at a picture the page
 * already fetched, a blob address, not at an /api route.)
 */

const SRC = path.resolve(__dirname, '../..');

const FILES = [
  'app/(dashboard)/dashboard/purchase-orders/page.tsx',
  'components/movements/movements-export.tsx',
  'components/orders/orders-export-menu.tsx',
  'components/po-imports/po-import-detail.tsx',
  'components/reports/book-order-totals/export-menu.tsx',
];

/** A `download` attribute on an anchor: on its own line, with a value, or inline on the `<a` line. */
const DOWNLOAD_ATTRIBUTE = /^\s*download(=\{.*\}|="[^"]*")?\s*$|<a\b[^\n]*\sdownload(\s|=|>)/m;

describe('export links leave the browser to treat a refusal as a page', () => {
  it.each(FILES)('%s: no anchor carries the download attribute', (file) => {
    const source = readFileSync(path.join(SRC, file), 'utf8');
    expect(source).toMatch(/<a\b/);
    expect(source).not.toMatch(DOWNLOAD_ATTRIBUTE);
  });

  it('the pattern sees the attribute where it was (a plant)', () => {
    expect('<a href={x}\n  download\n  aria-label="y">').toMatch(DOWNLOAD_ATTRIBUTE);
    expect('<a href={x} download aria-label="y">').toMatch(DOWNLOAD_ATTRIBUTE);
    expect('<a href={x}\n  download={`${sku}.png`}\n>').toMatch(DOWNLOAD_ATTRIBUTE);
    expect('void download(csvHref, "csv");').not.toMatch(DOWNLOAD_ATTRIBUTE);
  });
});
