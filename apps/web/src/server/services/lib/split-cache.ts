import 'server-only';

import { CACHE_ENTRY_LIMIT_BYTES } from '@/server/services/lib/cache-entry-size';

/**
 * F11-3: a list whose cached entry has outgrown Next's 2 MB entry limit is
 * stored in pieces instead of being recomputed on every visit.
 *
 * Next 16 stores no unstable_cache entry over 2 MB (see cache-entry-size.ts),
 * so a list past that size was read from the database again on every visit.
 * The pieces are separate entries, each well under the limit, that carry the
 * same tags and the same time to live as the whole entry, so one invalidation
 * clears every piece and nothing else about the loader changes.
 *
 * HOW A LIST IS SPLIT. The whole entry is still computed and stored first, as
 * before. When its measured size is past SPLIT_ENTRY_BUDGET_BYTES it answers a
 * small marker instead of the list (a few bytes, cached like any entry), which
 * names how many pieces the list is in. The reader then asks for each piece.
 * A piece is the part of the list whose row ids fall in one slice of the uuid
 * space (uuidSlice): ids are random, so the slices are about equal, and the
 * pieces joined in slice order are the list in id order, row for row, whether
 * it is read whole or in pieces. A piece is a plain read of its own slice, so
 * a piece that is missing (expired, evicted) is read again alone and is
 * correct on its own: a row belongs to exactly one slice, so no row is
 * repeated or left out however the pieces' ages differ. Any piece that fails
 * fails the whole read; a piece list is never answered short.
 *
 * Nothing here knows a loader's rows. A loader supplies the read of one slice,
 * the join, and the tags; this file supplies the sizes, the slices and the
 * marker.
 */

/**
 * The size past which the whole entry is not stored as one entry: 90 % of
 * Next's limit, which leaves room for the entry's own fields and tags.
 */
export const SPLIT_ENTRY_BUDGET_BYTES = Math.floor(0.9 * CACHE_ENTRY_LIMIT_BYTES);

/**
 * The size one piece is aimed at (half the limit). A piece may grow to the full
 * budget before it is refused, so a slice that holds 1.8 times its share
 * still fits; ids are random, so a slice is within a few percent of its share.
 */
export const SPLIT_PIECE_TARGET_BYTES = Math.floor(0.5 * CACHE_ENTRY_LIMIT_BYTES);

/** How many pieces a list is split in: a number that divides the 16 first digits of a uuid. */
export const SPLIT_COUNTS = [2, 4, 8, 16] as const;
export type SplitCount = (typeof SPLIT_COUNTS)[number];

/** What a whole entry answers in place of a list that is stored in pieces. */
export interface SplitMarker {
  cacheSplit: SplitCount;
  /** A loader's own note for its pieces (the sites' last link id), or null. */
  upTo?: string | null;
}

export function isSplitMarker(value: unknown): value is SplitMarker {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const n = (value as { cacheSplit?: unknown }).cacheSplit;
  return typeof n === 'number' && (SPLIT_COUNTS as readonly number[]).includes(n);
}

/** The fewest pieces whose share of `bytes` is at or under the target (16 at most). */
export function splitCountFor(bytes: number): SplitCount {
  for (const n of SPLIT_COUNTS) if (bytes / n <= SPLIT_PIECE_TARGET_BYTES) return n;
  return 16;
}

/** The rows of a slice have an id at or over `gte` and under `lt`; null is no bound. */
export interface UuidSlice {
  gte: string | null;
  lt: string | null;
}

const ZERO_TAIL = '0000000-0000-0000-0000-000000000000';

/**
 * Slice `index` of `count` over the uuid space, cut at the first hex digit:
 * the first slice has no lower bound and the last no upper bound, so a row is
 * in exactly one slice whatever its id. Hex digits compare in the same order
 * as the database's uuid order.
 */
export function uuidSlice(count: SplitCount, index: number): UuidSlice {
  if (!Number.isInteger(index) || index < 0 || index >= count) {
    throw new RangeError(`slice ${index} of ${count}`);
  }
  const width = 16 / count;
  return {
    gte: index === 0 ? null : `${(index * width).toString(16)}${ZERO_TAIL}`,
    lt: index === count - 1 ? null : `${((index + 1) * width).toString(16)}${ZERO_TAIL}`,
  };
}

/** Thrown inside a piece when the piece itself is over the budget (a skewed slice). Never cached. */
export const SPLIT_PIECE_OVER_BUDGET = 'split-cache: a piece is over the entry budget';

export function isPieceOverBudget(err: unknown): boolean {
  return err instanceof Error && err.message === SPLIT_PIECE_OVER_BUDGET;
}
