import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { HELD_FOR_ANOTHER_ACCOUNT_LINE } from './rejected-work';

/**
 * N70 (2026-12-09): Settings > Unsent work lists only the signed-in person's
 * own rows. Changes another account saved on this phone are said in one line,
 * with no list, no kind, no age and no Discard: they stay on the phone for
 * that account and go out when it signs in here again.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(MOBILE_ROOT, rel), 'utf8');
const screen = read('app/(drawer)/settings/rejected-work.tsx');
const queue = read('src/lib/queue.ts');
const cache = read('src/lib/cycle-count-cache.ts');

describe('Unsent work: the other accounts line', () => {
  it('is the recorded sentence', () => {
    expect(HELD_FOR_ANOTHER_ACCOUNT_LINE).toBe(
      'Changes saved by another account on this phone are waiting for that account.',
    );
  });

  it('the screen reads only a count of them and says the one line', () => {
    expect(screen).toContain('await countHeld()');
    expect(screen).toContain('{HELD_FOR_ANOTHER_ACCOUNT_LINE}');
    expect(screen).not.toContain('listHeld');
  });

  it('offers no Discard and lists none of their rows', () => {
    expect(screen).not.toContain('discardHeldAction');
    expect(screen).not.toContain('confirmDiscard');
    expect(screen).not.toMatch(/\bDiscard\b/);
    expect(screen).not.toContain('Queued by another account');
    expect(screen).not.toContain('QUEUED BY ANOTHER ACCOUNT');
    expect(screen).not.toContain('held.map(');
  });

  it('the phone keeps no way to list or discard another account’s rows', () => {
    expect(queue).not.toMatch(/export async function listHeld\(/);
    expect(cache).not.toMatch(/export async function discardHeldAction\(/);
  });
});

describe('"Nothing was left unsent." is decided on the person’s own rows', () => {
  const m = /const nothing =\s*([^;]+);/.exec(screen);
  const run = (names: Record<string, unknown>) =>
    new Function(...Object.keys(names), `return (${m![1]});`)(...Object.values(names)) as boolean;

  it('is said when the own list is empty, whatever another account left waiting', () => {
    expect(m).not.toBeNull();
    expect(run({ readFailed: false, rows: [], heldCount: 0 })).toBe(true);
    expect(run({ readFailed: false, rows: [], heldCount: 3 })).toBe(true);
  });

  it('is not said before both reads answered, after a failed read, or over own rows', () => {
    expect(run({ readFailed: false, rows: null, heldCount: 0 })).toBe(false);
    expect(run({ readFailed: false, rows: [], heldCount: null })).toBe(false);
    expect(run({ readFailed: true, rows: [], heldCount: 0 })).toBe(false);
    expect(run({ readFailed: false, rows: [{}], heldCount: 0 })).toBe(false);
  });
});
