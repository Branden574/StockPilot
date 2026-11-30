/**
 * Which purchase order number an import becomes.
 *
 * The number printed on the scanned document is the purchase order's number
 * and stays that way until a person edits it. A generated number
 * (next_po_number, "PO-2026-0052") is only for an import that has no number at
 * all. Three sources, strongest first:
 *   1. the number typed on the review screen when approving,
 *   2. the number typed before the scan ("entered", kept in parsed_json),
 *   3. the number read off the document ("scanned", parsed_json.poNumber).
 */

/** Same ceiling the manual create form enforces (createPoSchema). */
export const PO_NUMBER_MAX = 64;

/** Key inside po_imports.parsed_json that holds the number typed before the scan. */
export const ENTERED_PO_NUMBER_KEY = 'enteredPoNumber';

/** Trimmed text, or null when blank / not text. Length is judged separately. */
export function cleanPoNumber(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 ? t : null;
}

export type PoNumberSource = 'review' | 'entered' | 'scanned';

export interface ImportPoNumberChoice {
  /** The chosen number, or null when nothing was typed or scanned. */
  number: string | null;
  source: PoNumberSource | null;
  /** The number read from the document, when it differs from the chosen one. */
  scannedDiffers: string | null;
}

/** The two numbers an import carries inside parsed_json (untrusted shape). */
export function readImportPoNumbers(parsedJson: unknown): {
  entered: string | null;
  scanned: string | null;
} {
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return { entered: null, scanned: null };
  }
  const r = parsedJson as Record<string, unknown>;
  return { entered: cleanPoNumber(r[ENTERED_PO_NUMBER_KEY]), scanned: cleanPoNumber(r.poNumber) };
}

export function chooseImportPoNumber(args: {
  typedAtReview?: unknown;
  parsedJson: unknown;
}): ImportPoNumberChoice {
  const { entered, scanned } = readImportPoNumbers(args.parsedJson);
  const review = cleanPoNumber(args.typedAtReview);
  const number = review ?? entered ?? scanned;
  const source: PoNumberSource | null = review ? 'review' : entered ? 'entered' : scanned ? 'scanned' : null;
  return { number, source, scannedDiffers: scanned && number && scanned !== number ? scanned : null };
}
