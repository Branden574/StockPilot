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
 *
 * Every one goes through the shared checkPoNumber (packages/core).
 */
import { checkPoNumber, PO_NUMBER_MAX, poNumberRefusal } from '@stockpilot/core';

export { PO_NUMBER_MAX, poNumberRefusal };

/** Key inside po_imports.parsed_json that holds the number typed before the scan. */
export const ENTERED_PO_NUMBER_KEY = 'enteredPoNumber';

/**
 * The model's output with every key that is OURS removed. Only a person's
 * typed value may ever set enteredPoNumber, so a document that steers the model
 * into emitting that key cannot outrank the number it really printed.
 */
export function withoutOurKeys<T extends object>(modelOutput: T): T {
  const copy = { ...(modelOutput as Record<string, unknown>) };
  delete copy[ENTERED_PO_NUMBER_KEY];
  return copy as T;
}

/** The two numbers an import carries inside parsed_json (untrusted shape). */
export function readImportPoNumbers(parsedJson: unknown): {
  entered: string | null;
  scanned: string | null;
  /** The document had a number but it fails the check, so it counts as unread. */
  scannedRejected: boolean;
} {
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    return { entered: null, scanned: null, scannedRejected: false };
  }
  const r = parsedJson as Record<string, unknown>;
  const entered = checkPoNumber(r[ENTERED_PO_NUMBER_KEY]);
  const scanned = checkPoNumber(r.poNumber);
  return {
    entered: entered.ok ? entered.value : null,
    scanned: scanned.ok ? scanned.value : null,
    scannedRejected: !scanned.ok,
  };
}

export type ImportPoNumberChoice =
  | { refused: null; number: string | null; generate: boolean }
  | { refused: 'invalid_characters' | 'too_long'; number: null; generate: false };

/**
 * `typedAtReview`: undefined or null = the field was left out (an older phone):
 * keep the stored number. A string = the person's answer: blank means
 * "generate a number", anything else must pass the check.
 */
export function chooseImportPoNumber(args: {
  typedAtReview?: unknown;
  parsedJson: unknown;
}): ImportPoNumberChoice {
  if (typeof args.typedAtReview === 'string') {
    const r = checkPoNumber(args.typedAtReview);
    if (!r.ok) return { refused: r.reason, number: null, generate: false };
    return { refused: null, number: r.value, generate: r.value === null };
  }
  const { entered, scanned } = readImportPoNumbers(args.parsedJson);
  const number = entered ?? scanned;
  return { refused: null, number, generate: number === null };
}
