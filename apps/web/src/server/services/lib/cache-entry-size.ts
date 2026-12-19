import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { keepAlive } from '@/server/services/lib/defer';

/**
 * F11-3: a tripwire for large `unstable_cache` entries.
 *
 * Next 16 stores no unstable_cache entry over 2 MB (incremental-cache/index.js:
 * in production it console.warns and skips the write; `next dev` throws), and
 * there is no custom cache handler (next.config.ts). Past that every visit
 * recomputes the entry, with only Next's own log line to say so. Each large
 * entry measures itself on a cache miss, inside its own cached function (a hit
 * never runs it), and calls tripCacheEntrySize with the size it measured; past
 * 75 % of the limit it reports a warning through the error reporter, so the
 * cliff is seen before it is crossed.
 *
 * What a report carries: the entry's name, its size in bytes, the organization
 * id, the warehouse id (null for an entry that is not per warehouse) and an
 * optional row count. Ids only, never a name, a url or a row.
 *
 * Rate: once per entry, organization and warehouse per server instance per
 * hour. Past the limit every request recomputes the entry, and each would
 * report again.
 *
 * Not in this file: a cache key, a TTL, a tag or what an entry holds. The
 * loaders keep their own.
 */
export const CACHE_ENTRY_LIMIT_BYTES = 2 * 1024 * 1024;
export const CACHE_ENTRY_WARN_BYTES = 0.75 * CACHE_ENTRY_LIMIT_BYTES;
export const CACHE_ENTRY_REPORT_INTERVAL_MS = 60 * 60 * 1000;

const reportedAt = new Map<string, number>();

/**
 * True the first time `key` is asked for in an hour on this server instance,
 * false after that. For a log line that must follow the same hourly rule as
 * the reports (a caller that logs on every request would flood the log). A
 * key of its own: it must not be a report's key, or it would use up that
 * report's slot.
 */
export function claimHourlyLogSlot(key: string): boolean {
  const now = Date.now();
  const last = reportedAt.get(key);
  if (last !== undefined && now - last < CACHE_ENTRY_REPORT_INTERVAL_MS) return false;
  reportedAt.set(key, now);
  return true;
}

/** Test hook: forget what was reported. */
export function resetCacheEntryReportsForTest(): void {
  reportedAt.clear();
}

/**
 * The size of a value as Next measures its entry: JSON-encoded (unstable-cache.js)
 * and encoded again with the rest of the entry, so every quote is escaped. The
 * second pass runs over a string, which is cheap; the value itself is walked
 * once. Characters, which equal bytes for the ASCII that fills these entries
 * (ids, signed urls); a name with accents is a little over in bytes.
 *
 * Call it on a cache miss only, and once: reuse the number.
 */
export function cacheEntryBytes(value: unknown): number {
  return JSON.stringify(JSON.stringify(value)).length;
}

export interface CacheEntrySizeInput {
  /** The entry's name, e.g. "items_list_dataset". Stable: it is the alert's tag. */
  entry: string;
  /** Overrides the alert tag (default `cache_entry_size.<entry>`); keeps an older alert's name. */
  tag?: string;
  bytes: number;
  /** The organization id, or a lookup that is run only when a report is due. */
  organizationId: string | null | (() => PromiseLike<string | null>);
  warehouseId: string | null;
  /** Rows or entries inside, for the reader. */
  count?: number;
}

/**
 * Reports a warning when `bytes` passes the warning line (see the header).
 * Returns whether the entry is past the line, so the caller can keep its own
 * console line. Never throws.
 *
 * The loaders call it with `void`, so it keeps its own work alive: the promise
 * is handed to after() (lib/defer.ts keepAlive) and returned, and the report
 * is not cut off when the response is sent (fire-and-forget.guard.test.ts).
 */
export function tripCacheEntrySize(input: CacheEntrySizeInput): Promise<boolean> {
  const work = checkCacheEntrySize(input);
  keepAlive(work);
  return work;
}

async function checkCacheEntrySize(input: CacheEntrySizeInput): Promise<boolean> {
  if (input.bytes <= CACHE_ENTRY_WARN_BYTES) return false;
  try {
    const orgKey = typeof input.organizationId === 'function' ? '?' : (input.organizationId ?? '');
    const key = `${input.entry}:${orgKey}:${input.warehouseId ?? ''}`;
    const now = Date.now();
    const last = reportedAt.get(key);
    if (last !== undefined && now - last < CACHE_ENTRY_REPORT_INTERVAL_MS) return true;
    reportedAt.set(key, now);

    let organizationId: string | null;
    if (typeof input.organizationId === 'function') {
      try {
        organizationId = await input.organizationId();
      } catch {
        organizationId = null;
      }
    } else {
      organizationId = input.organizationId;
    }

    await reportError(new Error('A cache entry is near the 2 MB limit'), {
      tag: input.tag ?? `cache_entry_size.${input.entry}`,
      level: 'warning',
      organizationId,
      extra: {
        entry: input.entry,
        bytes: input.bytes,
        limitBytes: CACHE_ENTRY_LIMIT_BYTES,
        warehouseId: input.warehouseId,
        ...(input.count === undefined ? {} : { count: input.count }),
      },
    });
  } catch {
    // A tripwire must never fail the read it watches.
  }
  return true;
}
