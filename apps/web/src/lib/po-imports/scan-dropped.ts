import { MAX_SCAN_LINES } from '@/lib/po-scan/limits';

/** Key inside po_imports.parsed_json: how many lines a scan read past the limit and left out. */
export const DROPPED_LINE_COUNT_KEY = 'droppedLineCount';

/**
 * How many lines of a scan were left out, from an import's parsed_json
 * (untrusted shape): a positive whole number, else 0.
 */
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
