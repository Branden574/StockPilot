// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import { isArmed } from './armed';

/**
 * The host setting (design 2.4): only the exact word arms, and it is read at
 * every call. Security invariant: a near miss never arms.
 */

const NAME = 'STOCKPILOT_AUTO_RESPONSE';
const before = process.env[NAME];

afterEach(() => {
  if (before === undefined) delete process.env[NAME];
  else process.env[NAME] = before;
});

describe('isArmed', () => {
  it('is true for exactly "armed"', () => {
    process.env[NAME] = 'armed';
    expect(isArmed()).toBe(true);
  });

  it.each(['Armed', ' armed', 'armed ', 'armed\n', 'ARMED', '1', 'true', 'yes', 'on', ''])(
    'is false for %j',
    (value) => {
      process.env[NAME] = value;
      expect(isArmed()).toBe(false);
    },
  );

  it('is false when the variable is missing', () => {
    delete process.env[NAME];
    expect(isArmed()).toBe(false);
  });

  it('is read at every call, never kept from an earlier one', () => {
    process.env[NAME] = 'armed';
    expect(isArmed()).toBe(true);
    delete process.env[NAME];
    expect(isArmed()).toBe(false);
    process.env[NAME] = 'armed';
    expect(isArmed()).toBe(true);
    process.env[NAME] = 'disarmed';
    expect(isArmed()).toBe(false);
  });
});
