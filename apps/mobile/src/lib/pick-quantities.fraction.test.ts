import { describe, expect, it } from 'vitest';

import {
  isPickLineDirty,
  mergePickQuantities,
  pickedFromText,
  seedSavedQuantities,
} from './pick-quantities';

/**
 * A SAVED FRACTIONAL QUANTITY (quantity_picked 2.5, a unit of measure with
 * parts) is read back as it was saved. The digital pick seeds the field with
 * String(2.5) = "2.5"; reading that text by stripping every non-digit made it
 * 25, marked the line dirty on load, and Complete's flush would then have
 * saved 25 over the 2.5 (held only by the line's requested quantity).
 */
const LINE = '0d000000-0000-0000-0000-0000000000a1';

describe('a saved fractional picked quantity', () => {
  const lines = [{ id: LINE, quantity_picked: 2.5 }];
  const typed = mergePickQuantities({}, lines, false);
  const saved = seedSavedQuantities(lines);

  it('is shown as saved', () => {
    expect(typed[LINE]).toBe('2.5');
  });

  it('is read back unchanged, never 25', () => {
    expect(pickedFromText(typed[LINE]!, 30)).toBe(2.5);
  });

  it('does not make the line dirty by loading', () => {
    expect(isPickLineDirty(typed[LINE]!, saved[LINE]!, 30)).toBe(false);
  });

  it('a whole number typed on the number pad is read as before', () => {
    expect(pickedFromText('12', 30)).toBe(12);
    expect(pickedFromText('', 30)).toBe(0);
    expect(pickedFromText('45', 30)).toBe(30);
    expect(isPickLineDirty('3', 2.5, 30)).toBe(true);
  });
});

describe('reading a line quantity (the digital pick clampFor)', () => {
  it('a saved fraction is held to the requested quantity, like any other', () => {
    expect(pickedFromText('2.5', 2)).toBe(2);
  });

  it('typed text that is not a plain number is whole units (digits before a decimal point)', () => {
    expect(pickedFromText('2,5', 30)).toBe(2);
    expect(pickedFromText(' 7 ', 30)).toBe(7);
    expect(pickedFromText('-4', 30)).toBe(4);
    expect(pickedFromText('abc', 30)).toBe(0);
  });

  it('four decimals, as the database holds them', () => {
    expect(pickedFromText('0.30000000000000004', 30)).toBe(0.3);
  });

  it('a merging reload keeps the saved fraction unchanged and the line clean', () => {
    const lines = [{ id: LINE, quantity_picked: 2.5 }];
    const typed = mergePickQuantities({ [LINE]: '2.5' }, lines, true);
    expect(isPickLineDirty(typed[LINE]!, seedSavedQuantities(lines)[LINE]!, 30)).toBe(false);
  });
});
