// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The exit-address list as every instance holds it: a strict parse, a read of
 * the stored copy (public.sign_in_network_list, migration 0489) with the
 * service-role client and named columns, checked as strictly as the source's
 * answer, kept in memory, read again after STORE_RELOAD_AFTER_MS, not trusted
 * once its fetched_at is STALE_AFTER_MS old, and a lookup at sign-in that is
 * synchronous and never waits. AN INSTANCE NEVER CALLS THE SOURCE: fetch is a
 * spy that every test here expects untouched.
 *
 * Every address here is from the documentation ranges (192.0.2.0/24,
 * 198.51.100.0/24, 203.0.113.0/24). Nothing here reaches the network.
 */

type StoreAnswer = { data: unknown; error: unknown } | 'throw' | 'never' | Promise<{ data: unknown; error: unknown }>;

const h = vi.hoisted(() => ({
  env: { SECURITY_SIGN_IN_NETWORK_FLAG: '' as string },
  kept: [] as Promise<unknown>[],
  store: { data: null, error: null } as StoreAnswer,
  reads: [] as Array<{ table: string; columns: string; filters: Array<[string, unknown]> }>,
}));
vi.mock('@/lib/env', () => ({ env: h.env }));
const reportError = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/lib/defer', () => ({
  keepAlive: (p: Promise<unknown>) => {
    h.kept.push(p);
  },
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const read = { table, columns: '', filters: [] as Array<[string, unknown]> };
      const chain = {
        select: (columns: string) => {
          read.columns = columns;
          return chain;
        },
        eq: (col: string, value: unknown) => {
          read.filters.push([col, value]);
          return chain;
        },
        maybeSingle: () => {
          h.reads.push(read);
          const answer = h.store;
          if (answer === 'throw') return Promise.reject(new Error('made-up outage'));
          if (answer === 'never') return new Promise(() => undefined);
          if (answer instanceof Promise) return answer;
          return Promise.resolve(answer);
        },
      };
      return chain;
    },
  }),
}));

import {
  anonymizingNetworkLookup,
  anonymizingNetworkLookupAfterResponse,
  checkStoredCopy,
  COLD_START_WAIT_MS,
  EXIT_LIST_MAX_BYTES,
  EXIT_LIST_MAX_ENTRIES,
  EXIT_LIST_MAX_INVALID_SHARE,
  EXIT_LIST_MIN_ENTRIES,
  FETCHED_AT_SKEW_MS,
  loadStoredAnonymizingNetworkList,
  NETWORK_LIST_COLUMNS,
  parseExitList,
  resetAnonymizingNetworkListForTests,
  RETRY_AFTER_FAILURE_MS,
  STALE_AFTER_MS,
  STORE_RELOAD_AFTER_MS,
} from './anonymizing-network-list';

/** n distinct documentation addresses, in order across the three ranges. */
function docAddresses(n: number): string[] {
  const prefixes = ['192.0.2', '198.51.100', '203.0.113'];
  const out: string[] = [];
  for (const p of prefixes) {
    for (let i = 0; i < 256 && out.length < n; i += 1) out.push(`${p}.${i}`);
  }
  if (out.length < n) throw new Error('not enough documentation addresses');
  return out;
}

const LISTED = '203.0.113.7';
const NOT_LISTED = '198.51.100.250';
/** A good list: 301 addresses (300 in order, then LISTED), without NOT_LISTED. */
function goodList(): string[] {
  const list = docAddresses(300).filter((a) => a !== NOT_LISTED);
  if (!list.includes(LISTED)) list.push(LISTED);
  return list;
}

const T0 = Date.UTC(2026, 11, 1, 9, 0);
/** The stored row as the read answers it: fetched an hour before T0 unless said. */
function storedRow(over: Partial<{ addresses: unknown; entries: unknown; fetched_at: unknown }> = {}) {
  const list = goodList();
  return {
    data: {
      addresses: list.join('\n'),
      entries: list.length,
      fetched_at: new Date(T0 - 60 * 60_000).toISOString(),
      ...over,
    },
    error: null,
  };
}

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetAnonymizingNetworkListForTests();
  h.env.SECURITY_SIGN_IN_NETWORK_FLAG = '';
  h.kept = [];
  h.reads = [];
  h.store = storedRow();
  reportError.mockClear();
  fetchSpy = vi.fn(async () => {
    throw new Error('an instance must never call the network here');
  });
  vi.stubGlobal('fetch', fetchSpy);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  // No test in this file may reach the list's source.
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('parseExitList: strict, all or nothing', () => {
  it('the limits are the agreed ones (and 0489 checks the same counts and size)', () => {
    expect(EXIT_LIST_MIN_ENTRIES).toBe(200);
    expect(EXIT_LIST_MAX_ENTRIES).toBe(20_000);
    expect(EXIT_LIST_MAX_INVALID_SHARE).toBe(0.01);
    expect(EXIT_LIST_MAX_BYTES).toBe(1_000_000);
    expect(STALE_AFTER_MS).toBe(72 * 3_600_000);
    expect(STORE_RELOAD_AFTER_MS).toBe(3 * 3_600_000);
  });

  it('a valid list: every address, duplicates once', () => {
    const list = docAddresses(250);
    const parsed = parseExitList([...list, list[0]].join('\n'));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.addresses.size).toBe(250);
  });

  it('blank lines, spaces and Windows line ends are skipped, not counted as invalid', () => {
    const text = docAddresses(250).map((a, i) => (i % 10 === 0 ? `\n  ${a} \r\n\n` : a)).join('\n');
    const parsed = parseExitList(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.addresses.has('192.0.2.0')).toBe(true);
  });

  it('a few bad lines (within the share) are dropped; more than the share refuses the whole list', () => {
    const good = docAddresses(300);
    const fewBad = parseExitList([...good, 'not an address', '192.0.2.256'].join('\n'));
    expect(fewBad.ok).toBe(true);
    if (fewBad.ok) expect(fewBad.addresses.size).toBe(300);
    const bad = Array.from({ length: 4 }, (_, i) => `<html>${i}`);
    expect(parseExitList([...good, ...bad].join('\n'))).toEqual({ ok: false, why: 'invalid_share' });
  });

  it('only a plain dotted quad: no leading zeros, no ranges, no IPv6, no port', () => {
    const good = docAddresses(250);
    for (const odd of ['203.0.113.01', '203.0.113.0/24', '2001:db8::1', '203.0.113.1:80', '203.0.113', '203.0.113.1.5']) {
      const parsed = parseExitList([...good, odd].join('\n'));
      expect(parsed.ok, odd).toBe(true);
      if (parsed.ok) {
        expect(parsed.addresses.size, odd).toBe(250);
        expect(parsed.addresses.has(odd), odd).toBe(false);
      }
    }
  });

  it('too few or too many entries refuses the list', () => {
    expect(parseExitList(docAddresses(199).join('\n'))).toEqual({ ok: false, why: 'too_few' });
    expect(parseExitList('')).toEqual({ ok: false, why: 'too_few' });
    expect(
      parseExitList(docAddresses(600).join('\n'), { min: 200, max: 500, invalidShare: 0.01 }),
    ).toEqual({ ok: false, why: 'too_many' });
  });
});

describe('the stored copy: read by name, checked as strictly as the source', () => {
  it('one read of the one row, with the service-role client and named columns', async () => {
    expect(await loadStoredAnonymizingNetworkList()).toEqual({ ok: true, entries: 301 });
    expect(h.reads).toEqual([
      { table: 'sign_in_network_list', columns: NETWORK_LIST_COLUMNS, filters: [['id', true]] },
    ]);
    expect(NETWORK_LIST_COLUMNS).toBe('addresses, entries, fetched_at');
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });

  it('a stored copy that fails the check is refused, and the copy in hand is kept', async () => {
    await loadStoredAnonymizingNetworkList();
    const list = goodList();
    const bad: Array<Record<string, unknown>> = [
      { addresses: '<html>not a list</html>' },
      { addresses: list.join('\n'), entries: list.length + 1 },
      { addresses: list.join('\n'), entries: '301' },
      { addresses: list.slice(0, 199).join('\n'), entries: 199 },
      { addresses: 12345 },
      { addresses: list.join('\n') + '\n'.repeat(EXIT_LIST_MAX_BYTES) },
      { fetched_at: 'not a time' },
      { fetched_at: null },
      { fetched_at: new Date(T0 + FETCHED_AT_SKEW_MS + 60_000).toISOString() },
    ];
    for (const over of bad) {
      expect(checkStoredCopy({ ...storedRow().data, ...over }, T0), JSON.stringify(over).slice(0, 60)).toEqual({
        ok: false,
        reason: 'unusable',
      });
    }
    h.store = storedRow({ addresses: '<html>not a list</html>' });
    vi.setSystemTime(T0 + STORE_RELOAD_AFTER_MS + 1);
    expect(await loadStoredAnonymizingNetworkList()).toEqual({ ok: false, reason: 'unusable' });
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), {
      tag: 'security.sign-in-network-list',
      level: 'warning',
    });
  });

  it('a stored copy fetched more than 72 hours ago is refused as stale', () => {
    const row = storedRow({ fetched_at: new Date(T0 - STALE_AFTER_MS - 1).toISOString() }).data;
    expect(checkStoredCopy(row, T0)).toEqual({ ok: false, reason: 'stale' });
    const fresh = storedRow({ fetched_at: new Date(T0 - STALE_AFTER_MS + 60_000).toISOString() }).data;
    expect(checkStoredCopy(fresh, T0).ok).toBe(true);
  });

  it('no row, a read error and a read that throws each answer unknown at sign-in', async () => {
    for (const [answer, reason] of [
      [{ data: null, error: null }, 'empty'],
      [{ data: null, error: { code: '57014', message: 'timeout' } }, 'unreadable'],
      ['throw', 'unreadable'],
    ] as const) {
      resetAnonymizingNetworkListForTests();
      h.store = answer;
      expect(await loadStoredAnonymizingNetworkList()).toEqual({ ok: false, reason });
      expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    }
  });
});

describe('the table not there yet (a web release ahead of migration 0489)', () => {
  it.each(['PGRST205', '42P01'])('%s: no stored copy, every sign-in unknown, one info line per instance', async (code) => {
    h.store = { data: null, error: { code, message: 'relation does not exist' } };
    expect(await loadStoredAnonymizingNetworkList()).toEqual({ ok: false, reason: 'no_store' });
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    vi.setSystemTime(T0 + RETRY_AFTER_FAILURE_MS + 1);
    expect(await loadStoredAnonymizingNetworkList()).toEqual({ ok: false, reason: 'no_store' });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]![1]).toEqual({ tag: 'security.sign-in-network-list', level: 'info' });
  });
});

describe('the copy in hand: read again after 3 hours, trusted for 72 hours from when it was fetched', () => {
  it('a copy read more than 3 hours ago is still used, and a background read is started', async () => {
    await loadStoredAnonymizingNetworkList();
    h.reads = [];
    vi.setSystemTime(T0 + STORE_RELOAD_AFTER_MS - 1);
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    expect(h.kept).toHaveLength(0);
    vi.setSystemTime(T0 + STORE_RELOAD_AFTER_MS + 1);
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    expect(h.kept).toHaveLength(1);
    await h.kept[0];
    expect(h.reads).toHaveLength(1);
  });

  it('staleness counts from the stored fetched_at, not from when this instance read it', async () => {
    // Fetched 71 hours before T0, read at T0.
    h.store = storedRow({ fetched_at: new Date(T0 - 71 * 3_600_000).toISOString() });
    await loadStoredAnonymizingNetworkList();
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    // Two hours later the copy in hand is only 2 hours old here, but 73 hours past its fetch.
    vi.setSystemTime(T0 + 2 * 3_600_000);
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
  });

  it('a stored copy no newer than the stale one keeps every answer unknown until a newer one is read', async () => {
    h.store = storedRow({ fetched_at: new Date(T0 - 71 * 3_600_000).toISOString() });
    await loadStoredAnonymizingNetworkList();
    vi.setSystemTime(T0 + STORE_RELOAD_AFTER_MS + 1);
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    expect(await h.kept[0]).toEqual({ ok: false, reason: 'stale' });
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    // The cron stores a new copy; the next read after the wait takes it.
    h.store = storedRow({ fetched_at: new Date(T0 + STORE_RELOAD_AFTER_MS).toISOString() });
    vi.setSystemTime(T0 + STORE_RELOAD_AFTER_MS + RETRY_AFTER_FAILURE_MS + 2);
    anonymizingNetworkLookup(LISTED);
    await h.kept[h.kept.length - 1];
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });

  it('after a failed read, this instance waits before trying again', async () => {
    h.store = { data: null, error: { code: '57014', message: 'timeout' } };
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    await h.kept[0];
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    expect(h.reads).toHaveLength(1);
    h.store = storedRow();
    vi.setSystemTime(T0 + RETRY_AFTER_FAILURE_MS + 1);
    anonymizingNetworkLookup(LISTED);
    await h.kept[h.kept.length - 1];
    expect(h.reads).toHaveLength(2);
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });

  it('one read at a time: a second caller shares the first one', async () => {
    const a = loadStoredAnonymizingNetworkList();
    const b = loadStoredAnonymizingNetworkList();
    expect(a).toBe(b);
    await a;
    expect(h.reads).toHaveLength(1);
  });
});

describe('the lookup at sign-in', () => {
  it('match and no match, by set membership', async () => {
    await loadStoredAnonymizingNetworkList();
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    expect(anonymizingNetworkLookup(`::ffff:${LISTED}`)).toBe('match');
    expect(anonymizingNetworkLookup(NOT_LISTED)).toBe('no_match');
    expect(anonymizingNetworkLookup('2001:db8::7')).toBe('no_match');
    expect(anonymizingNetworkLookup(null)).toBe('no_match');
    expect(anonymizingNetworkLookup('unknown')).toBe('no_match');
  });

  it('no copy yet: answers unknown at once, synchronously, and starts the read in the background without waiting for it', () => {
    // A read that never answers: if the lookup waited on it, it would never return.
    h.store = 'never';
    const answer = anonymizingNetworkLookup(LISTED);
    expect(answer).toBe('unknown');
    expect(answer).not.toBeInstanceOf(Promise);
    expect(h.reads).toHaveLength(1);
    expect(h.kept).toHaveLength(1);
    // A second sign-in meanwhile starts no second read.
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    expect(h.reads).toHaveLength(1);
  });

  it('switched off: no read, every answer off', async () => {
    h.env.SECURITY_SIGN_IN_NETWORK_FLAG = 'OFF';
    expect(anonymizingNetworkLookup(LISTED)).toBe('off');
    expect(await loadStoredAnonymizingNetworkList()).toEqual({ ok: false, reason: 'off' });
    expect(h.reads).toHaveLength(0);
    expect(h.kept).toHaveLength(0);
  });

  it('any other value of the switch leaves it on', async () => {
    h.env.SECURITY_SIGN_IN_NETWORK_FLAG = 'on';
    await loadStoredAnonymizingNetworkList();
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });
});

describe('after the response, a cold instance waits a little for its first read', () => {
  it('the wait is about a second', () => {
    expect(COLD_START_WAIT_MS).toBe(1_000);
  });

  it('a first read that answers within the wait: the sign-in is matched', async () => {
    let release: (v: { data: unknown; error: unknown }) => void = () => undefined;
    h.store = new Promise((resolve) => {
      release = resolve;
    });
    const asked = anonymizingNetworkLookupAfterResponse(LISTED);
    expect(h.reads).toHaveLength(1);
    release(storedRow());
    expect(await asked).toBe('match');
    expect(h.reads).toHaveLength(1);
  });

  it('a first read that does not answer within the wait: unknown after the wait, and the sign-in itself never waited', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
    h.store = 'never';
    // The synchronous question (the one a sign-in's own answer could ask) returns at once.
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    resetAnonymizingNetworkListForTests();
    let settled: string | null = null;
    const asked = anonymizingNetworkLookupAfterResponse(LISTED).then((a) => {
      settled = a;
      return a;
    });
    await vi.advanceTimersByTimeAsync(COLD_START_WAIT_MS - 10);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(20);
    expect(await asked).toBe('unknown');
  });

  it('with a copy in hand it answers at once, without waiting', async () => {
    await loadStoredAnonymizingNetworkList();
    h.store = 'never';
    expect(await anonymizingNetworkLookupAfterResponse(LISTED)).toBe('match');
  });
});
