// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import { isArmed } from './armed';

/**
 * The host setting (design 2.4): only the exact word arms, and it is read at
 * every call. Security invariant: a near miss never arms.
 */

const NAME = 'STOCKPILOT_AUTO_RESPONSE';
const before = process.env[NAME];
/** The host's own settings, which must never arm it (review S5). */
const OTHERS = ['VERCEL_ENV', 'NODE_ENV', 'VERCEL', 'CI'] as const;
const othersBefore = Object.fromEntries(OTHERS.map((k) => [k, process.env[k]]));

afterEach(() => {
  if (before === undefined) delete process.env[NAME];
  else process.env[NAME] = before;
  // NODE_ENV is typed read-only; the test sets and restores it as text.
  const env = process.env as Record<string, string | undefined>;
  for (const k of OTHERS) {
    const was = othersBefore[k];
    if (was === undefined) delete env[k];
    else env[k] = was;
  }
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

  it('is false in production, on the host and in CI while the variable is missing or not exact', () => {
    const env = process.env as Record<string, string | undefined>;
    env.VERCEL_ENV = 'production';
    env.NODE_ENV = 'production';
    env.VERCEL = '1';
    env.CI = 'true';
    delete process.env[NAME];
    expect(isArmed()).toBe(false);
    process.env[NAME] = 'production';
    expect(isArmed()).toBe(false);
    process.env[NAME] = 'armed';
    expect(isArmed()).toBe(true);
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
