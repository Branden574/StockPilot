import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/** Source pins: the screens cannot be rendered under vitest (native modules). */
const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), 'utf8');

describe('mobile PO number wiring', () => {
  it('the scan screen sends a typed PO number, and never for separate imports', () => {
    const src = read('../../app/scan-po/index.tsx');
    expect(src).toMatch(/mode !== 'separate' && poNumberText\.trim\(\)/);
    expect(src).toContain("name: 'poNumber'");
  });

  it('the approve sheet sends the PO number shown on the sheet', () => {
    const src = read('../../app/po-import/[id].tsx');
    // Always a string: empty means generate, and an older build leaves the key out.
    expect(src).toContain('poNumber: poNumberText.trim(),');
    expect(src).not.toContain('poNumberText.trim() || null');
    expect(src).toContain('checkPoNumber(r.poNumber)');
    expect(src).toContain('defaultPoNumber={header.entered_po_number ?? header.po_number}');
  });
});
