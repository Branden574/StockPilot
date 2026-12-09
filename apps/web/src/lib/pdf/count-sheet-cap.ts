/**
 * Disclosed render cap for the cycle-count PDF.
 *
 * The count-sheet route no longer clamps its line fetch at 1000 rows, so a
 * big-warehouse count can push tens of thousands of lines into
 * @react-pdf/renderer — which builds the whole document in memory and will
 * OOM / hit the serverless time budget well before 50k rows. Rendering must
 * therefore be bounded, but a SILENT bound is exactly the bug class this
 * program keeps killing (repo rule: silent caps are bugs; disclosed caps are
 * acceptable). So: render at most PDF_MAX_LINES lines and, when the count is
 * larger, disclose the truncation with a prominent first-page banner.
 *
 * Kept as a pure helper (no react-pdf imports) so the cap + banner decision
 * is unit-testable without rendering a PDF.
 */

/** Hard ceiling on lines rendered into one cycle-count PDF: one part
 *  (COUNT_SHEET_PART_SIZE in core). Was 10,000 until F14-4: react-pdf's render
 *  time grows faster than the row count, and 10,000 rows took many minutes. */
export const PDF_MAX_LINES = 1_000;

/**
 * Caps `lines` at `max` and returns the banner for the part this render is,
 * or null when everything fits (<= max renders the full sheet, no banner).
 * Call AFTER the PDF's own order so "the first N" are part 1 of the count.
 *
 * F14: the route prints a count over the cap in numbered parts
 * (count-sheet-parts.ts), so it never hands this more than `max` lines. This
 * stays as the one-render guard for any other caller: what it renders is
 * exactly part 1, and the banner says so and names the other parts.
 */
export function capCountSheetLines<T>(
  lines: readonly T[],
  max: number = PDF_MAX_LINES,
): { lines: readonly T[]; banner: string | null } {
  if (lines.length <= max) return { lines, banner: null };
  return {
    lines: lines.slice(0, max),
    banner: countSheetPartsBanner({
      part: 1,
      parts: Math.ceil(lines.length / max),
      firstLine: 1,
      lastLine: max,
    }),
  };
}

const fmt = new Intl.NumberFormat('en-US');

/** "line 1,001" / "lines 1 to 1,000". */
export function countSheetLinesSpan(firstLine: number, lastLine: number): string {
  return firstLine === lastLine
    ? `line ${fmt.format(firstLine)}`
    : `lines ${fmt.format(firstLine)} to ${fmt.format(lastLine)}`;
}

/** "part 2" / "parts 2 and 3" / "parts 1, 2, 4 and 5". */
function partsList(numbers: readonly number[]): string {
  const names = numbers.map((n) => fmt.format(n));
  if (names.length === 1) return `part ${names[0]}`;
  return `parts ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The first-page banner of one part of a count that prints in more than one:
 * "This count prints in 3 parts. This is part 1 (lines 1 to 1,000). Print
 * parts 2 and 3 as well, at the same time." Null for a one-part count.
 */
export function countSheetPartsBanner(p: {
  part: number;
  parts: number;
  firstLine: number;
  lastLine: number;
}): string | null {
  if (p.parts <= 1) return null;
  const others = Array.from({ length: p.parts }, (_, i) => i + 1).filter((n) => n !== p.part);
  return (
    `This count prints in ${fmt.format(p.parts)} parts. ` +
    `This is part ${fmt.format(p.part)} (${countSheetLinesSpan(p.firstLine, p.lastLine)}). ` +
    `Print ${partsList(others)} as well, at the same time.`
  );
}
