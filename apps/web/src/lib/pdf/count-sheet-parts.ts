/**
 * The count sheet's one total order, and its numbered parts (F14, design
 * section 7).
 *
 * One PDF renders at most PDF_MAX_LINES lines, so a bigger count prints as
 * parts of the SAME count. That only works if every part is cut from the same
 * order: the order here is total (it ends on the line id, which is unique), so
 * within one read every line the reader can see lands in exactly one part,
 * and the row numbers run on from part to part. Two separate part requests
 * each read the lines again; an edit to a name or SKU between them can move a
 * line, which is why every part prints the time it was made.
 *
 * The number of lines and parts is always the length of the line array the
 * caller read under its own rules, never a stored total.
 *
 * Pure: no react-pdf, no data access.
 */

import {
  COUNT_SHEET_PART_SIZE,
  countSheetPartCount,
  countSheetPartRange,
  type CountSheetPartRange,
} from '@stockpilot/core';

/** The fields the order and the parts read. CycleCountPdfLine has them all. */
export interface OrderableCountLine {
  /** The cycle_count_lines id: unique, the order's last tie-break. The
   *  route always sets it; without it ties keep their input order. */
  lineId?: string;
  sku: string;
  name: string;
  expectedQuantity: number;
  countedQuantity?: number | null;
  groupId?: string | null;
  groupName?: string | null;
}

export type CountSheetKind = 'count_sheet' | 'variance_report';

/** The key of the ungrouped block (groupCountSheetLines uses the same one). */
export const UNGROUPED_BLOCK_KEY = '__ungrouped';
/** What a group block is called when its name could not be read. */
export const UNNAMED_GROUP_NAME = 'Product group';

const collator = new Intl.Collator('en-US', { sensitivity: 'variant', numeric: true });

/** Text order for names and SKUs: numeric ("AB-2" before "AB-10"), case and accents kept apart. */
export function compareCountSheetText(a: string, b: string): number {
  return collator.compare(a, b);
}

/** Plain code-unit order: the tie-break for ids, which never compare equal unless equal. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The name a group block prints under. */
export function countSheetGroupName(l: { groupName?: string | null }): string {
  return l.groupName ?? UNNAMED_GROUP_NAME;
}

/**
 * Group blocks first, by name then group id; the ungrouped lines last. A
 * count with no groups compares equal here for every pair.
 */
export function compareCountSheetGroups(
  a: { groupId?: string | null; groupName?: string | null },
  b: { groupId?: string | null; groupName?: string | null },
): number {
  const ag = a.groupId ?? null;
  const bg = b.groupId ?? null;
  if (ag === bg) return 0;
  if (ag === null) return 1;
  if (bg === null) return -1;
  return (
    compareCountSheetText(countSheetGroupName(a), countSheetGroupName(b)) || compareIds(ag, bg)
  );
}

function varianceOf(l: OrderableCountLine): number {
  return Math.abs((l.countedQuantity ?? l.expectedQuantity) - l.expectedQuantity);
}

/**
 * The sheet's total order. Count sheet: group block, SKU, name, line id.
 * Variance report: group block, biggest variance first, SKU, name, line id.
 * The group block comes first in both so the printed blocks run in the same
 * order as the row numbers.
 */
export function orderCountSheetLines<T extends OrderableCountLine>(
  lines: readonly T[],
  kind: CountSheetKind,
): T[] {
  return [...lines].sort((a, b) => {
    const byGroup = compareCountSheetGroups(a, b);
    if (byGroup !== 0) return byGroup;
    if (kind === 'variance_report') {
      const dv = varianceOf(b) - varianceOf(a);
      if (dv !== 0) return dv;
    }
    return (
      compareCountSheetText(a.sku ?? '', b.sku ?? '') ||
      compareCountSheetText(a.name ?? '', b.name ?? '') ||
      compareIds(a.lineId ?? '', b.lineId ?? '')
    );
  });
}

/** Where one part sits in the whole count. What the sheet prints about it. */
export interface CountSheetPartInfo {
  part: number;
  parts: number;
  /** 1-based number of the part's first line in the whole count (0 when it has none). */
  firstLine: number;
  lastLine: number;
  /** Lines in the whole count, as this reader read them. */
  lineTotal: number;
  /** True when any line of the whole count is in a product group, so every
   *  part prints in group blocks even if its own lines are all ungrouped. */
  grouped: boolean;
  /** Blocks on this part that also have lines on another part: their
   *  subtotal covers this part only. In print order. */
  continuingGroupKeys: string[];
}

export interface CountSheetPart<T> extends CountSheetPartInfo {
  lines: T[];
}

function rangeFor(part: number, lineCount: number, size: number): CountSheetPartRange | null {
  if (size === COUNT_SHEET_PART_SIZE) return countSheetPartRange(part, lineCount);
  // A smaller part size: only for tests and the visual proof.
  const parts = lineCount <= size ? 1 : Math.ceil(lineCount / size);
  if (!Number.isInteger(part) || part < 1 || part > parts) return null;
  const start = Math.min((part - 1) * size, lineCount);
  const end = Math.min(start + size, lineCount);
  return { part, parts, firstLine: end > start ? start + 1 : 0, lastLine: end, start, end };
}

function blockKey(l: { groupId?: string | null }): string {
  return l.groupId ?? UNGROUPED_BLOCK_KEY;
}

/**
 * Part `part` of an ORDERED line array (orderCountSheetLines), or null when
 * that part does not exist. Parts are contiguous slices of `size` lines.
 */
export function countSheetPart<T extends OrderableCountLine>(
  ordered: readonly T[],
  part: number,
  size: number = COUNT_SHEET_PART_SIZE,
): CountSheetPart<T> | null {
  const r = rangeFor(part, ordered.length, size);
  if (!r) return null;
  const lines = ordered.slice(r.start, r.end);
  const grouped = ordered.some((l) => l.groupId);
  const continuingGroupKeys: string[] = [];
  if (grouped && lines.length > 0) {
    const before = r.start > 0 ? blockKey(ordered[r.start - 1]!) : null;
    const after = r.end < ordered.length ? blockKey(ordered[r.end]!) : null;
    const first = blockKey(lines[0]!);
    const last = blockKey(lines[lines.length - 1]!);
    // The order keeps each block contiguous, so only the first and the last
    // block on a part can have lines on a neighbouring part.
    if (before === first) continuingGroupKeys.push(first);
    if (after === last && !continuingGroupKeys.includes(last)) continuingGroupKeys.push(last);
  }
  return {
    part: r.part,
    parts: r.parts,
    firstLine: r.firstLine,
    lastLine: r.lastLine,
    lineTotal: ordered.length,
    grouped,
    continuingGroupKeys,
    lines,
  };
}

/** Every part of an ORDERED line array, in order. At least one (empty) part. */
export function countSheetParts<T extends OrderableCountLine>(
  ordered: readonly T[],
  size: number = COUNT_SHEET_PART_SIZE,
): CountSheetPart<T>[] {
  const count =
    size === COUNT_SHEET_PART_SIZE
      ? countSheetPartCount(ordered.length)
      : ordered.length <= size
        ? 1
        : Math.ceil(ordered.length / size);
  return Array.from({ length: count }, (_, i) => countSheetPart(ordered, i + 1, size)!);
}
