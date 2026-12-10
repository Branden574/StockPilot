import { describe, expect, it } from 'vitest';

import { countSheetMinPages, pdfPageCount } from './count-sheet-pages';

describe('countSheetMinPages (N84)', () => {
  it('is a floor from the 22 pt row and the 792 pt page', () => {
    expect(countSheetMinPages(0)).toBe(1);
    expect(countSheetMinPages(1)).toBe(1);
    expect(countSheetMinPages(36)).toBe(1); // 36 x 22 = 792
    expect(countSheetMinPages(37)).toBe(2);
    expect(countSheetMinPages(1_000)).toBe(28); // a real part prints on 35
  });
});

describe('pdfPageCount (N84)', () => {
  it('counts page objects and not the page tree', () => {
    const pdf = Buffer.from(
      '%PDF-1.3\n/Type /Pages /Count 3\n/Type /Page\n/Type /Page\n/Type /Page\n',
    );
    expect(pdfPageCount(pdf)).toBe(3);
    expect(pdfPageCount(Buffer.from('%PDF-1.3\n/Type /Pages\n'))).toBe(0);
  });
});
