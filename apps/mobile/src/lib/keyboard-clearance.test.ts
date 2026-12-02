import { describe, expect, it } from 'vitest';

import { FIELD_KEYBOARD_CLEARANCE, scrollToClearKeyboard } from './keyboard-clearance';

// Figures from walk E (iPhone 17 Pro, iOS 26.5, number pad): the first key row
// starts at 590pt, the keyboard's glass at about 566pt.
const KEY_ROW_TOP = 590;
const GLASS_TOP = 566;

describe('scrollToClearKeyboard', () => {
  it('clears more than the glass iOS draws above the keys', () => {
    expect(FIELD_KEYBOARD_CLEARANCE).toBeGreaterThan(KEY_ROW_TOP - GLASS_TOP);
  });

  it('AX3, newer look: the box seen half under the keyboard ends whole above the glass', () => {
    // nA-pro-ax3-typed: the box spans 537 to 609pt.
    const by = scrollToClearKeyboard(609, KEY_ROW_TOP);
    expect(by).toBe(609 + FIELD_KEYBOARD_CLEARANCE - KEY_ROW_TOP);
    expect(609 - by).toBeLessThan(GLASS_TOP);
  });

  it('AX5: a box whose bottom is under the keyboard ends clear of it (Classic and newer look)', () => {
    for (const bottom of [573, 590]) {
      const by = scrollToClearKeyboard(bottom, KEY_ROW_TOP);
      expect(by).toBeGreaterThan(0);
      expect(bottom - by).toBeLessThan(GLASS_TOP);
    }
  });

  it('when the reported top is the glass itself, the box still ends clear', () => {
    const by = scrollToClearKeyboard(609, GLASS_TOP);
    expect(609 - by).toBe(GLASS_TOP - FIELD_KEYBOARD_CLEARANCE);
  });

  it('never moves a box that is already clear', () => {
    expect(scrollToClearKeyboard(300, KEY_ROW_TOP)).toBe(0);
    expect(scrollToClearKeyboard(KEY_ROW_TOP - FIELD_KEYBOARD_CLEARANCE, KEY_ROW_TOP)).toBe(0);
    expect(scrollToClearKeyboard(-120, KEY_ROW_TOP)).toBe(0);
  });

  it('a failed measurement or no keyboard moves nothing', () => {
    expect(scrollToClearKeyboard(NaN, KEY_ROW_TOP)).toBe(0);
    expect(scrollToClearKeyboard(undefined, KEY_ROW_TOP)).toBe(0);
    expect(scrollToClearKeyboard(609, null)).toBe(0);
    expect(scrollToClearKeyboard(609, 0)).toBe(0);
    expect(scrollToClearKeyboard(609, Infinity)).toBe(0);
  });

  it('a clearance that is not a positive number means none', () => {
    expect(scrollToClearKeyboard(600, 590, NaN)).toBe(10);
    expect(scrollToClearKeyboard(600, 590, -5)).toBe(10);
  });
});
