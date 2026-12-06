import { readdirSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import * as copy from './proposed-copy';

/**
 * The phone follow-up's new sentences (2026-12), word for word, so a change
 * of wording is seen in review; and spelled only in proposed-copy.ts, so the
 * owner's answer is one edit in one place.
 */

const MOBILE_ROOT = path.resolve(__dirname, '../..');

describe('the proposed sentences, word for word', () => {
  it.each([
    [
      'NOT_IN_WORKSPACE_COPY',
      copy.NOT_IN_WORKSPACE_COPY,
      "You're not in a workspace right now. Ask an admin to add you, then pull down to refresh.",
    ],
    [
      'PICK_RACK_NOT_FOUND_PHONE_COPY',
      copy.PICK_RACK_NOT_FOUND_PHONE_COPY,
      'A rack you chose no longer exists. The racks shown are up to date; choose again.',
    ],
    [
      'PICK_RACK_NOT_HOLDING_PHONE_COPY',
      copy.PICK_RACK_NOT_HOLDING_PHONE_COPY,
      'A rack you chose no longer holds this item. The racks shown are up to date; choose again.',
    ],
    [
      'PICK_RACK_SHORT_PHONE_COPY',
      copy.PICK_RACK_SHORT_PHONE_COPY,
      'A rack you chose holds less than the quantity you chose from it. The racks shown are up to date; choose again.',
    ],
    [
      'pickRackShortPhoneSentence',
      copy.pickRackShortPhoneSentence('2', '3'),
      'A rack you chose holds 2, less than the 3 you chose from it. The racks shown are up to date; choose again.',
    ],
    ['PICK_RACK_NOT_FOUND_FIRST', copy.PICK_RACK_NOT_FOUND_FIRST, 'A rack you chose no longer exists.'],
    ['PICK_RACK_NOT_HOLDING_FIRST', copy.PICK_RACK_NOT_HOLDING_FIRST, 'A rack you chose no longer holds this item.'],
    [
      'PICK_RACK_SHORT_FIRST',
      copy.PICK_RACK_SHORT_FIRST,
      'A rack you chose holds less than the quantity you chose from it.',
    ],
    [
      'pickRackShortFirst',
      copy.pickRackShortFirst('2', '3'),
      'A rack you chose holds 2, less than the 3 you chose from it.',
    ],
    [
      'PICK_RACK_CHOICES_UNREADABLE_PHONE_COPY',
      copy.PICK_RACK_CHOICES_UNREADABLE_PHONE_COPY,
      'The rack choices could not be read. Choose them again.',
    ],
    [
      'PICK_RACKS_REFRESH_FAILED_KEPT_COPY',
      copy.PICK_RACKS_REFRESH_FAILED_KEPT_COPY,
      "The racks couldn't be refreshed. Your rack choices are kept and will be checked when you complete picking.",
    ],
    [
      'PICK_RACK_CHOICE_DROPPED_COPY',
      copy.PICK_RACK_CHOICE_DROPPED_COPY,
      'A rack you chose for this line is no longer listed, so the suggested racks are shown again.',
    ],
    [
      'PICK_RACK_SAME_ITEM_COPY',
      copy.PICK_RACK_SAME_ITEM_COPY,
      "This item is on more than one line of this order, so its racks can't be chosen here. Each of its lines is taken in the usual order, which can include places not listed here.",
    ],
  ])('%s', (_name, actual, expected) => {
    expect(actual).toBe(expected);
  });

  it('the phone never tells a picker to reload a page, and never says "book" for a quantity', () => {
    const all = Object.values(copy).map((v) => (typeof v === 'function' ? v('1', '2') : v));
    for (const sentence of all) {
      expect(sentence).not.toMatch(/reload/i);
      expect(sentence).not.toMatch(/\bbook\b/i);
    }
  });
});

/** Every .ts/.tsx file under the app's own folders, tests excluded. */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe('the words are spelled only in proposed-copy.ts', () => {
  it('no screen or module spells a proposed sentence itself', () => {
    const values: unknown[] = Object.values(copy);
    const fixed = values.filter((v): v is string => typeof v === 'string');
    const files = [...sources(path.join(MOBILE_ROOT, 'app')), ...sources(path.join(MOBILE_ROOT, 'src'))].filter(
      (f) => path.basename(f) !== 'proposed-copy.ts',
    );
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      for (const sentence of fixed) {
        expect(src.includes(sentence), `${path.relative(MOBILE_ROOT, file)} spells "${sentence}"`).toBe(false);
      }
    }
  });
});
