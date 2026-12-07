import { describe, expect, it } from 'vitest';

import { checkPoNumber, PO_NUMBER_MAX, poNumberRefusal } from './po-number';

describe('checkPoNumber', () => {
  it('trims and collapses inner whitespace runs to one space', () => {
    expect(checkPoNumber('  ABC-1 \t  2\n3 ')).toEqual({ ok: true, value: 'ABC-1 2 3' });
  });
  it('blank or not text means nothing given', () => {
    for (const v of ['', '   ', null, undefined, 5]) expect(checkPoNumber(v)).toEqual({ ok: true, value: null });
  });
  it('refuses control, format and zero-width or non-breaking space characters', () => {
    for (const bad of ['ABC\u0000-1', 'ABC\u0007', 'ABC​-1', 'ABC‮1', 'ABC -1', 'ABC⁠', '﻿ABC', 'A 1', 'A B', 'A‍1']) {
      expect(checkPoNumber(bad)).toEqual({ ok: false, reason: 'invalid_characters' });
    }
  });
  it('allows exactly 64 characters and refuses 65', () => {
    expect(checkPoNumber('N'.repeat(PO_NUMBER_MAX))).toEqual({ ok: true, value: 'N'.repeat(64) });
    expect(checkPoNumber('N'.repeat(65))).toEqual({ ok: false, reason: 'too_long' });
  });
  it('has a plain sentence for each refusal', () => {
    expect(poNumberRefusal('too_long')).toMatch(/64/);
    expect(poNumberRefusal('invalid_characters')).toMatch(/hidden/);
  });
});
