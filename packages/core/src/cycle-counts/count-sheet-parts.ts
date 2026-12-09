/**
 * Count sheets in numbered parts (F14).
 *
 * One part is 1,000 lines. The count sheet's render time grows much faster
 * than its line count (measured 2026-12-09: 800 lines 4.4 s, 1,600 lines
 * 20 s), so a part must stay small enough to render well inside the request
 * budget. The count-sheet render limit is the same number, so any count over
 * 1,000 lines prints as parts of the SAME count: part 1 is lines 1 to 1,000,
 * part 2 is 1,001 to 2,000, and so on, over one total order of the lines, so
 * every line the reader may see is in exactly one part. Line numbers run
 * across parts.
 *
 * Pure math only. The number of lines is always the length of the line array
 * the reader read (never a stored total), so a reader who sees fewer lines
 * gets fewer parts.
 */

/** Lines in one part, and the one-render limit of the count-sheet PDF. */
export const COUNT_SHEET_PART_SIZE = 1_000;

/** The largest `?part=` the form check accepts (before any data is read). */
export const COUNT_SHEET_PART_MAX = 9_999;

export const COUNT_SHEET_PRINT_TOGETHER_COPY = 'Print all parts together. Each part shows when it was made.';

export interface CountSheetPartRange {
  part: number;
  parts: number;
  /** 1-based number of the first line on this part (0 when the count shows no lines). */
  firstLine: number;
  /** 1-based number of the last line on this part. */
  lastLine: number;
  /** Slice bounds into the ordered line array: lines.slice(start, end). */
  start: number;
  end: number;
}

const fmt = new Intl.NumberFormat('en-US');

/** How many parts a sheet of `lineCount` lines prints in (at least 1). */
export function countSheetPartCount(lineCount: number): number {
  if (!Number.isFinite(lineCount) || lineCount <= COUNT_SHEET_PART_SIZE) return 1;
  return Math.ceil(lineCount / COUNT_SHEET_PART_SIZE);
}

/** The lines of part `part`, or null when that part does not exist. */
export function countSheetPartRange(part: number, lineCount: number): CountSheetPartRange | null {
  const parts = countSheetPartCount(lineCount);
  if (!Number.isInteger(part) || part < 1 || part > parts) return null;
  const total = Number.isFinite(lineCount) && lineCount > 0 ? Math.floor(lineCount) : 0;
  const start = Math.min((part - 1) * COUNT_SHEET_PART_SIZE, total);
  const end = Math.min(start + COUNT_SHEET_PART_SIZE, total);
  return { part, parts, firstLine: end > start ? start + 1 : 0, lastLine: end, start, end };
}

/**
 * The FORM of a `?part=` value, checked before the export limit and before any
 * lines are read: absent, or a whole number 1 to 9,999 written plainly.
 * Whether that part exists is a separate check against the lines read.
 */
export function parseCountSheetPart(
  raw: string | null | undefined,
): { ok: true; part: number | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, part: null };
  if (!/^[1-9]\d{0,3}$/.test(raw)) return { ok: false };
  const n = Number(raw);
  return n <= COUNT_SHEET_PART_MAX ? { ok: true, part: n } : { ok: false };
}

/** "Part 1 of 3". */
export function countSheetPartLabel(part: number, parts: number): string {
  return `Part ${fmt.format(part)} of ${fmt.format(parts)}`;
}

/** "Lines 1,001 to 2,000". */
export function countSheetPartLinesLabel(r: CountSheetPartRange): string {
  return `Lines ${fmt.format(r.firstLine)} to ${fmt.format(r.lastLine)}`;
}
