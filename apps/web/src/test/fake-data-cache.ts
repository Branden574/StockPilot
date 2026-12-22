/**
 * A stand-in for Next 16's unstable_cache and revalidateTag that keeps the
 * rules a test of a cached loader needs, copied from the installed Next
 * (next/dist/server/web/spec-extension/unstable-cache.js and
 * server/lib/incremental-cache/index.js):
 *
 *   - the entry key is the wrapped function's text, the key parts and the
 *     JSON of the arguments;
 *   - a result is stored as JSON; a throw stores nothing;
 *   - an entry whose whole record, JSON-encoded, is over 2 MiB is NOT stored
 *     (production logs a warning and skips the write);
 *   - revalidateTag clears every entry that carries the tag;
 *   - an entry older than its revalidate seconds is a miss.
 *
 * Time is a number the test moves (`clock.now`), never the real clock.
 * Tests only: nothing in the app imports this file.
 */
export const FAKE_CACHE_ENTRY_LIMIT = 2 * 1024 * 1024;

interface StoredEntry {
  body: string | undefined;
  tags: string[];
  expiresAt: number;
}

export function createFakeDataCache() {
  const store = new Map<string, StoredEntry>();
  const clock = { now: 0 };
  const stats = { hits: 0, misses: 0, writes: 0, refusedOversize: 0 };

  function unstable_cache<Args extends unknown[], R>(
    cb: (...args: Args) => Promise<R>,
    keyParts: string[] = [],
    options: { revalidate?: number | false; tags?: string[] } = {},
  ): (...args: Args) => Promise<R> {
    const fixedKey = `${cb.toString()}-${keyParts.join(',')}`;
    return async (...args: Args): Promise<R> => {
      const key = `${fixedKey}-${JSON.stringify(args)}`;
      const found = store.get(key);
      if (found && found.expiresAt > clock.now) {
        stats.hits += 1;
        return (found.body !== undefined ? JSON.parse(found.body) : undefined) as R;
      }
      stats.misses += 1;
      const result = await cb(...args);
      const revalidate = typeof options.revalidate === 'number' ? options.revalidate : 31536000;
      const body = JSON.stringify(result);
      const record = {
        kind: 'FETCH',
        data: { headers: {}, body, status: 200, url: '' },
        revalidate,
      };
      if (JSON.stringify(record).length > FAKE_CACHE_ENTRY_LIMIT) {
        stats.refusedOversize += 1;
        return result;
      }
      stats.writes += 1;
      store.set(key, {
        body,
        tags: options.tags ?? [],
        expiresAt: clock.now + revalidate * 1000,
      });
      return result;
    };
  }

  function revalidateTag(tag: string): void {
    for (const [key, entry] of store) if (entry.tags.includes(tag)) store.delete(key);
  }

  return {
    unstable_cache,
    revalidateTag,
    store,
    clock,
    stats,
    reset() {
      store.clear();
      clock.now = 0;
      stats.hits = stats.misses = stats.writes = stats.refusedOversize = 0;
    },
    /** Keys currently stored whose text contains `part`. */
    keysWith(part: string): string[] {
      return [...store.keys()].filter((k) => k.includes(part));
    },
  };
}

export type FakeDataCache = ReturnType<typeof createFakeDataCache>;
