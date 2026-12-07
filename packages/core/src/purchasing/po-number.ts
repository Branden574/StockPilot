/**
 * One validator for a purchase order number that comes from a person or from a
 * scanned document: the scan (what the model read), the box typed before the
 * scan and the box on the review screen. Web and phone share it.
 *
 * Trim; refuse control characters (Unicode Cc), invisible/format characters
 * (Cf) and non-breaking or zero-width spaces; collapse runs of ordinary
 * whitespace to one space; at most PO_NUMBER_MAX characters.
 *
 * Not the rule for renaming a purchase order by hand (that allows 100 and is
 * left alone); see the branch notes.
 */
export const PO_NUMBER_MAX = 64;

export type PoNumberCheck =
  | { ok: true; value: string | null }
  | { ok: false; reason: 'invalid_characters' | 'too_long' };

const FORBIDDEN = /[\p{Cc}\p{Cf}   ​⁠﻿]/u;

/** Blank or not text is `{ ok: true, value: null }` (nothing given). */
export function checkPoNumber(raw: unknown): PoNumberCheck {
  if (typeof raw !== 'string') return { ok: true, value: null };
  // Tab and line breaks are ordinary whitespace: they collapse, they do not refuse.
  if (FORBIDDEN.test(raw.replace(/[\t\n\r]/g, ' '))) return { ok: false, reason: 'invalid_characters' };
  const value = raw.replace(/\s+/g, ' ').trim();
  if (value === '') return { ok: true, value: null };
  if (value.length > PO_NUMBER_MAX) return { ok: false, reason: 'too_long' };
  return { ok: true, value };
}

/** The plain sentence for a TYPED number that failed. */
export function poNumberRefusal(reason: 'invalid_characters' | 'too_long'): string {
  return reason === 'too_long'
    ? `A PO number can be at most ${PO_NUMBER_MAX} characters.`
    : 'A PO number can use letters, digits, spaces and punctuation only. Remove any hidden or special characters and try again.';
}
