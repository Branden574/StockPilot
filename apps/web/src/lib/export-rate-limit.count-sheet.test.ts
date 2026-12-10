// @vitest-environment node
// Node, not a DOM: a browser-like Request drops the header names a page may
// not set (Sec-Fetch-*), and the server receives them as sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * N72 / REVIEW-1020 finding 1: a count over 1,000 lines prints in parts, and
 * each part was one unit of the shared export budget (40 an hour). A count of
 * 41 parts or more could not be printed in one sitting, and part 41 wrote the
 * export-burst audit row and sent the organization's alert in the printer's
 * name. Now the first charged print of a count (any part) pays for every
 * other part of that same count for the hour, once each, for that person in
 * that organization. Everything else is charged as before:
 *   - a different count is charged (the free parts are keyed on the count);
 *   - the same part again is charged (each part is free once an hour);
 *   - a part number past the count's parts when it was paid for is charged;
 *   - another person, or the same person in another organization, is charged;
 *   - a window older than an hour is charged;
 *   - a limiter or read that fails is charged (never free by accident);
 *   - another origin's page is never free (exportRateLimited refuses it).
 * The record of a paid count is written only after the count was read and
 * the part existed, so a made-up count id can never make parts free.
 */

const h = vi.hoisted(() => ({
  /** rate_limit_buckets rows by key, as the service client sees them. */
  rows: new Map<string, { count: number; window_started_at: string; window_ms: number }>(),
  readFails: false,
  writeFails: false,
  upserts: [] as unknown[],
  /** Keys the once-a-part limiter has counted (limit 1 each). */
  limiterCounts: new Map<string, number>(),
  limiterFails: false,
}));

vi.mock('./rate-limit', () => ({
  checkRateLimit: vi.fn(async (key: string, limit: number) => {
    if (h.limiterFails)
      return { allowed: false, count: limit, resetAt: Date.now() + 1, failed: true };
    const n = (h.limiterCounts.get(key) ?? 0) + 1;
    if (n > limit) return { allowed: false, count: limit, resetAt: Date.now() + 1 };
    h.limiterCounts.set(key, n);
    return { allowed: true, count: n, resetAt: Date.now() + 1 };
  }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      expect(table).toBe('rate_limit_buckets');
      return {
        select: () => ({
          eq: (_col: string, key: string) => ({
            maybeSingle: async () =>
              h.readFails
                ? { data: null, error: { message: 'read failed' } }
                : { data: h.rows.get(key) ?? null, error: null },
          }),
        }),
        upsert: async (
          rows: Array<{ key: string; count: number; window_started_at: string; window_ms: number }>,
        ) => {
          h.upserts.push(rows);
          if (h.writeFails) return { error: { message: 'write failed' } };
          for (const r of rows) h.rows.set(r.key, r);
          // The once-a-part limiter shares the table: a written part row is
          // a part already counted.
          for (const r of rows)
            if (r.key.startsWith('export-count-sheet-part:')) h.limiterCounts.set(r.key, 1);
          return { error: null };
        },
      };
    },
  }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

import { countSheetPartAlreadyPaid, noteCountSheetPrinted } from './export-rate-limit';
import { checkRateLimit } from './rate-limit';

const URL_ = 'https://app.test/api/cycle-counts/cc-1/pdf?part=2';
const req = (headers: Record<string, string> = {}) => new Request(URL_, { headers });

const COUNT = '0a000000-0000-4000-8000-0000000000c1';
const OTHER_COUNT = '0a000000-0000-4000-8000-0000000000c2';

beforeEach(() => {
  vi.clearAllMocks();
  h.rows.clear();
  h.limiterCounts.clear();
  h.upserts = [];
  h.readFails = false;
  h.writeFails = false;
  h.limiterFails = false;
});

describe('count sheet parts: one export unit per count per hour', () => {
  it('nothing paid yet: no part is free', async () => {
    for (const part of [1, 2, 3]) {
      expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, part)).toBe(false);
    }
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it('after part 1 of 3 was paid for, parts 2 and 3 are free once each; part 1 again is not', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 1)).toBe(false);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(true);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 3)).toBe(true);
    // The same parts again are charged.
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(false);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 3)).toBe(false);
  });

  it('a 50-part count prints in one sitting for one unit', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 50);
    for (let part = 2; part <= 50; part++) {
      expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, part)).toBe(true);
    }
  });

  it('a part past the parts the count had when paid for is never free', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 4)).toBe(false);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 9_999)).toBe(false);
  });

  it('the count id is matched whatever its letter case, so a re-cased id is not a new paid record (REVIEW-1043)', async () => {
    const UPPER = COUNT.toUpperCase();
    await noteCountSheetPrinted('user-1', 'org-1', UPPER, 1, 3);
    for (const rows of h.upserts as Array<Array<{ key: string }>>) {
      for (const r of rows) expect(r.key).toBe(r.key.toLowerCase());
    }
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(true);
    // Part 2 again, spelled the other way, is charged: the once-a-part record is shared too.
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', UPPER, 2)).toBe(false);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', UPPER, 3)).toBe(true);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 3)).toBe(false);
  });

  it('another count, another person or another organization is charged', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', OTHER_COUNT, 2)).toBe(false);
    expect(await countSheetPartAlreadyPaid(req(), 'user-2', 'org-1', COUNT, 2)).toBe(false);
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-2', COUNT, 2)).toBe(false);
  });

  it('a one-part count writes nothing (there is no other part to make free)', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 1);
    expect(h.upserts).toEqual([]);
  });

  it('the record lasts one hour', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3);
    const [paid] = [...h.rows.entries()].find(([k]) => !k.startsWith('export-count-sheet-part:'))!;
    const row = h.rows.get(paid)!;
    expect(row.window_ms).toBe(60 * 60 * 1000);
    h.rows.set(paid, {
      ...row,
      window_started_at: new Date(Date.now() - 60 * 60 * 1000 - 1).toISOString(),
    });
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(false);
  });

  it('a read that fails, a limiter that fails or a write that fails means charged, never free', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3);
    h.readFails = true;
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(false);
    h.readFails = false;
    h.limiterFails = true;
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(false);
    h.limiterFails = false;

    h.rows.clear();
    h.limiterCounts.clear();
    h.writeFails = true;
    await expect(noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3)).resolves.toBeUndefined();
    expect(await countSheetPartAlreadyPaid(req(), 'user-1', 'org-1', COUNT, 2)).toBe(false);
  });

  it("another origin's page is never free, and touches nothing", async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 3);
    const paid = await countSheetPartAlreadyPaid(
      req({
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      }),
      'user-1',
      'org-1',
      COUNT,
      2,
    );
    expect(paid).toBe(false);
    expect(checkRateLimit).not.toHaveBeenCalled();
    // Part 2 is still free for the person's own page.
    expect(
      await countSheetPartAlreadyPaid(
        req({ 'sec-fetch-site': 'same-origin' }),
        'user-1',
        'org-1',
        COUNT,
        2,
      ),
    ).toBe(true);
  });

  it('the phone (a Bearer token, no Fetch Metadata) gets the same free parts', async () => {
    await noteCountSheetPrinted('user-1', 'org-1', COUNT, 1, 2);
    expect(
      await countSheetPartAlreadyPaid(
        req({ authorization: 'Bearer phone-token' }),
        'user-1',
        'org-1',
        COUNT,
        2,
      ),
    ).toBe(true);
  });
});
