import { describe, expect, it } from 'vitest';

import { isValidIsbn10, isValidIsbn13 } from '@stockpilot/core';

import { extractIsbnsFromText } from './isbn-extract';

/**
 * extractIsbnsFromText (B76). It runs an ISBN-13 pattern, then an ISBN-10
 * pattern, over the same text, and the second pass did not know the first
 * one's matches. An ISBN-13 written with a dash or a space after its 978 or
 * 979 prefix holds ten digits the ISBN-10 pattern also matches, so it was
 * counted twice: once as itself and once as a made-up ISBN-10. A dashed list
 * of 26 books counted as 52, past the AI Assistant's limit of 50, and Bulk
 * ISBN import showed a failed lookup row for each made-up ISBN-10.
 *
 * Now each checksum-valid ISBN-13 match is hidden from the ISBN-10 pass. A
 * 13-digit reading that fails its checksum is not hidden, so a real ISBN-10
 * after a stray "978" is still found. The order is unchanged: ISBN-13 hits
 * first (PO imports read only the first hit).
 */

/** `count` made-up, checksum-valid ISBN-13s, each different. */
function madeUpIsbn13s(count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const first12 = `978030640${String(i).padStart(3, '0')}`;
    let sum = 0;
    for (let d = 0; d < 12; d++) sum += (d % 2 === 0 ? 1 : 3) * Number(first12[d]);
    return `${first12}${(10 - (sum % 10)) % 10}`;
  });
}

/** 9780306400001 -> 978-0-306-40000-1 */
function dashed(isbn13: string): string {
  return `${isbn13.slice(0, 3)}-${isbn13.slice(3, 4)}-${isbn13.slice(4, 7)}-${isbn13.slice(7, 12)}-${isbn13.slice(12)}`;
}

describe('extractIsbnsFromText', () => {
  it('reads an ISBN-13 written with dashes or spaces once', () => {
    for (const text of ['978-0-306-40615-7', '978 0 306 40615 7', '978-0306406157']) {
      expect(extractIsbnsFromText(text), text).toEqual(['9780306406157']);
    }
    // A 979 ISBN-13 has no ISBN-10; its first ten digits were added as one.
    expect(extractIsbnsFromText('979-10-90636-07-1')).toEqual(['9791090636071']);
  });

  it('counts 26 dashed ISBN-13s as 26, not 52', () => {
    const isbns = madeUpIsbn13s(26);
    expect(isbns.every((isbn) => isValidIsbn13(isbn))).toBe(true);
    expect(new Set(isbns).size).toBe(26);
    const list = isbns.map(dashed).join('\n');
    expect(extractIsbnsFromText(list)).toEqual(isbns);
  });

  it('reads an ISBN-13 without separators, and an ISBN-10 on its own, as before', () => {
    expect(extractIsbnsFromText('9780306406157')).toEqual(['9780306406157']);
    expect(isValidIsbn10('0306406152')).toBe(true);
    expect(extractIsbnsFromText('0-306-40615-2')).toEqual(['0306406152']);
    expect(extractIsbnsFromText('ISBN 030640615X.')).toEqual(['030640615X']);
    expect(extractIsbnsFromText('')).toEqual([]);
  });

  it('keeps a real ISBN-10 beside an ISBN-13, with the ISBN-13 first', () => {
    // PO imports read the first hit only (po-imports-lines.ts), so ISBN-13
    // hits stay ahead of ISBN-10 hits.
    expect(extractIsbnsFromText('ABC 0306406152 then 978-0-306-40615-7')).toEqual([
      '9780306406157',
      '0306406152',
    ]);
  });

  it('still finds a real ISBN-10 after a stray 978 (that 13-digit reading fails its checksum)', () => {
    expect(isValidIsbn13('9780306406152')).toBe(false);
    expect(extractIsbnsFromText('978 0306406152')).toContain('0306406152');
  });

  it('hides the ISBN-13 itself, not the character before it', () => {
    // The match can start with the character before the ISBN. A hidden span
    // one place off would leave the ISBN's last or first digit visible, and
    // with a 9-digit number one space away it would read as a made-up ISBN-10
    // ("7 123456789" -> 7123456789, "123456789 9" -> 1234567899).
    expect(extractIsbnsFromText('ISBN 978-0-306-40615-7 123456789')).toEqual(['9780306406157']);
    expect(extractIsbnsFromText('123456789 978-0-306-40615-7')).toEqual(['9780306406157']);
  });

  it('lists a repeated ISBN once', () => {
    expect(extractIsbnsFromText('978-0-306-40615-7\n9780306406157\n978 0 306 40615 7')).toEqual([
      '9780306406157',
    ]);
  });
});
