import { describe, expect, it } from 'vitest';

import {
  REPORT_PDF_MAX_ROWS,
  reportPdfTooManyRowsText,
  reportPdfTooManyRowsReason,
} from './report-row-limit';

describe('the report PDF row limit', () => {
  it('is 4,000 rows', () => {
    expect(REPORT_PDF_MAX_ROWS).toBe(4_000);
  });

  it('says in words what to do, with and without a period to shorten', () => {
    expect(reportPdfTooManyRowsText(4_512, { shorterPeriod: true })).toBe(
      'Too many rows for one PDF (4,512; the limit is 4,000). Choose a shorter period, or download the CSV instead.',
    );
    expect(reportPdfTooManyRowsText(9_001, { shorterPeriod: false })).toBe(
      'Too many rows for one PDF (9,001; the limit is 4,000). Download the CSV instead.',
    );
  });

  it('gives no reason up to the limit, the sentence past it', () => {
    expect(reportPdfTooManyRowsReason(0, { shorterPeriod: false })).toBeNull();
    expect(reportPdfTooManyRowsReason(4_000, { shorterPeriod: false })).toBeNull();
    expect(reportPdfTooManyRowsReason(4_001, { shorterPeriod: false })).toBe(
      'Too many rows for one PDF (4,001; the limit is 4,000). Download the CSV instead.',
    );
  });
});
