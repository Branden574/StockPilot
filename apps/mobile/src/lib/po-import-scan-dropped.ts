/**
 * A SCAN THAT KEPT ONLY PART OF THE DOCUMENT, said on the phone's review.
 *
 * The web's scan keeps at most 500 lines and stores how many it read and left
 * out in po_imports.parsed_json.droppedLineCount (a positive whole number;
 * absent for older scans and for scans that kept everything). The words and
 * the reading are the web's (apps/web/src/lib/po-imports/scan-dropped.ts),
 * word for word. The review screen already reads parsed_json for its header
 * fields, so this adds no read.
 *
 * Pure and platform-free.
 */

/** The web's scan line limit (apps/web/src/lib/po-scan/limits.ts). Keep equal. */
export const MAX_SCAN_LINES = 500;

/** Key inside po_imports.parsed_json: how many lines a scan read past the limit and left out. */
export const DROPPED_LINE_COUNT_KEY = 'droppedLineCount';

/** How many lines of a scan were left out (untrusted shape): a positive whole number, else 0. */
export function readDroppedLineCount(parsedJson: unknown): number {
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) return 0;
  const v = (parsedJson as Record<string, unknown>)[DROPPED_LINE_COUNT_KEY];
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;
}

/** What the review says when a scan kept only part of the document. */
export function droppedScanLinesSentence(dropped: number): string {
  return (
    `Only the first ${MAX_SCAN_LINES} lines of this scan were kept. ` +
    `${dropped} more ${dropped === 1 ? 'line was' : 'lines were'} read and left out, so this import is not the whole document. ` +
    'Add the rest another way, for example by scanning the remaining pages as a separate import.'
  );
}

/** The notice for one import: only a scan (source_type 'scan', as the web's isScan), only when lines were left out. */
export function scanDroppedNotice(sourceType: string, parsedJson: unknown): string | null {
  if (sourceType !== 'scan') return null;
  const dropped = readDroppedLineCount(parsedJson);
  return dropped > 0 ? droppedScanLinesSentence(dropped) : null;
}
