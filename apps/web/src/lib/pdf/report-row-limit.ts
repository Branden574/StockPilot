/**
 * The most rows one report PDF holds (/api/reports/[slug]/pdf), and the
 * sentence that says so. A file past it is refused with a sentence before any
 * photo is fetched or byte rendered, never cut and never left to time out.
 *
 * Why 4,000. Measured on a laptop with no database (made-up rows, the shared
 * report table, 2026-12-20): 4,000 rows take about 2 to 4 s (about 0.5 to 1 ms
 * a row, in step with the rows) and peak at about 0.8 to 1 GB of memory (about
 * 160 MB plus 0.15 MB a row; 6,000 rows are about 1.1 GB, 12,000 about 2.3 GB)
 * against the route's 1,769 MB. Memory, not time, decides the limit: at 4,000
 * rows a server three times slower than the laptop still finishes in about
 * 12 s of the route's 60 s, and about 0.8 GB is left for the request, the
 * photos and the server itself. Before the table was made linear, 4,000 rows
 * took 60 to 110 s and 1.9 to 2.1 GB, and 3,000 rows was already near the 60 s
 * limit, so no report that could be made before is refused now. The limit sits
 * at four times the largest organization's item count today.
 *
 * Browser-safe (no server imports): the report pages read the same limit to
 * switch their PDF button off with the same sentence.
 */
export const REPORT_PDF_MAX_ROWS = 4_000;

const n = (count: number): string => count.toLocaleString('en-US');

/**
 * 'Too many rows for one PDF (4,512; the limit is 4,000). Choose a shorter
 * period, or download the CSV instead.' With no period to shorten (a report
 * whose rows are every item): 'Too many rows for one PDF (4,512; the limit is
 * 4,000). Download the CSV instead.'
 */
export function reportPdfTooManyRowsText(count: number, opts: { shorterPeriod: boolean }): string {
  const lead = `Too many rows for one PDF (${n(count)}; the limit is ${n(REPORT_PDF_MAX_ROWS)}).`;
  return opts.shorterPeriod
    ? `${lead} Choose a shorter period, or download the CSV instead.`
    : `${lead} Download the CSV instead.`;
}

/** The sentence when `count` rows are past the limit, else null. */
export function reportPdfTooManyRowsReason(
  count: number,
  opts: { shorterPeriod: boolean },
): string | null {
  return count > REPORT_PDF_MAX_ROWS ? reportPdfTooManyRowsText(count, opts) : null;
}
