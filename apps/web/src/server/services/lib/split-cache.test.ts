import { describe, expect, it } from 'vitest';

import { seeded, uuidFrom } from '@/test/cache-bounds-fixtures';

import { CACHE_ENTRY_LIMIT_BYTES } from './cache-entry-size';
import {
  isPieceOverBudget,
  isSplitMarker,
  SPLIT_COUNTS,
  SPLIT_ENTRY_BUDGET_BYTES,
  SPLIT_PIECE_OVER_BUDGET,
  SPLIT_PIECE_TARGET_BYTES,
  splitCountFor,
  uuidSlice,
} from './split-cache';

const inSlice = (id: string, s: { gte: string | null; lt: string | null }) =>
  (s.gte === null || id >= s.gte) && (s.lt === null || id < s.lt);

describe('split-cache: sizes', () => {
  it('the budget leaves room under the limit and a piece is aimed at half of it', () => {
    expect(SPLIT_ENTRY_BUDGET_BYTES).toBeLessThan(CACHE_ENTRY_LIMIT_BYTES);
    expect(SPLIT_ENTRY_BUDGET_BYTES).toBeGreaterThan(0.85 * CACHE_ENTRY_LIMIT_BYTES);
    expect(SPLIT_PIECE_TARGET_BYTES).toBe(CACHE_ENTRY_LIMIT_BYTES / 2);
  });

  it('splitCountFor picks the fewest pieces whose share is at or under the target', () => {
    expect(splitCountFor(SPLIT_ENTRY_BUDGET_BYTES + 1)).toBe(2);
    expect(splitCountFor(2 * SPLIT_PIECE_TARGET_BYTES)).toBe(2);
    expect(splitCountFor(2 * SPLIT_PIECE_TARGET_BYTES + 1)).toBe(4);
    expect(splitCountFor(4 * SPLIT_PIECE_TARGET_BYTES + 1)).toBe(8);
    expect(splitCountFor(8 * SPLIT_PIECE_TARGET_BYTES + 1)).toBe(16);
    expect(splitCountFor(1e12)).toBe(16);
  });
});

describe('split-cache: slices of the uuid space', () => {
  it('every id is in exactly one slice, for every count', () => {
    const rand = seeded(3);
    const ids = [
      '00000000-0000-0000-0000-000000000000',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
      '0fffffff-ffff-4fff-bfff-ffffffffffff',
      '10000000-0000-4000-8000-000000000000',
      ...Array.from({ length: 2000 }, () => uuidFrom(rand)),
    ];
    for (const count of SPLIT_COUNTS) {
      const slices = Array.from({ length: count }, (_, i) => uuidSlice(count, i));
      for (const id of ids) {
        expect(slices.filter((s) => inSlice(id, s))).toHaveLength(1);
      }
    }
  });

  it('slices joined in order are in id order: each upper bound is the next lower bound', () => {
    for (const count of SPLIT_COUNTS) {
      const slices = Array.from({ length: count }, (_, i) => uuidSlice(count, i));
      expect(slices[0]!.gte).toBeNull();
      expect(slices[count - 1]!.lt).toBeNull();
      for (let i = 0; i < count - 1; i += 1) expect(slices[i]!.lt).toBe(slices[i + 1]!.gte);
    }
  });

  it('random ids fall about evenly: no slice of 8 holds more than 1.2 times its share', () => {
    const rand = seeded(9);
    const ids = Array.from({ length: 4000 }, () => uuidFrom(rand));
    const slices = Array.from({ length: 8 }, (_, i) => uuidSlice(8, i));
    for (const s of slices) {
      const n = ids.filter((id) => inSlice(id, s)).length;
      expect(n).toBeLessThan((4000 / 8) * 1.2);
      expect(n).toBeGreaterThan((4000 / 8) * 0.8);
    }
  });

  it('refuses an index outside the count', () => {
    expect(() => uuidSlice(4, 4)).toThrow(RangeError);
    expect(() => uuidSlice(4, -1)).toThrow(RangeError);
    expect(() => uuidSlice(4, 1.5)).toThrow(RangeError);
  });
});

describe('split-cache: the marker', () => {
  it('is recognised by its count, and a list or another object is not a marker', () => {
    expect(isSplitMarker({ cacheSplit: 4 })).toBe(true);
    expect(isSplitMarker({ cacheSplit: 8, upTo: null })).toBe(true);
    expect(isSplitMarker({ cacheSplit: 3 })).toBe(false);
    expect(isSplitMarker({ cacheSplit: '4' })).toBe(false);
    expect(isSplitMarker({ items: [], placement: {} })).toBe(false);
    expect(isSplitMarker([])).toBe(false);
    expect(isSplitMarker(null)).toBe(false);
    expect(isSplitMarker(undefined)).toBe(false);
  });

  it('a piece over the budget is told apart from any other error', () => {
    expect(isPieceOverBudget(new Error(SPLIT_PIECE_OVER_BUDGET))).toBe(true);
    expect(isPieceOverBudget(new Error('connection reset'))).toBe(false);
    expect(isPieceOverBudget('x')).toBe(false);
  });
});
