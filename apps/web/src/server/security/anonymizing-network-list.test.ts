// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The published exit-address list (record only, stage 1): a strict parse, a
 * hardened fetch of one fixed address, a list held in memory that a failed
 * refresh never replaces and that is not trusted once it is old, and a lookup
 * at sign-in that is synchronous and never waits on the network.
 *
 * Every address here is from the documentation ranges (192.0.2.0/24,
 * 198.51.100.0/24, 203.0.113.0/24). Nothing here reaches the network.
 */

const h = vi.hoisted(() => ({
  env: { SECURITY_SIGN_IN_NETWORK_FLAG: '' as string },
  kept: [] as Promise<unknown>[],
}));
vi.mock('@/lib/env', () => ({ env: h.env }));
const reportError = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/lib/defer', () => ({
  keepAlive: (p: Promise<unknown>) => {
    h.kept.push(p);
  },
}));

import {
  anonymizingNetworkLookup,
  EXIT_LIST_MAX_BYTES,
  EXIT_LIST_MAX_ENTRIES,
  EXIT_LIST_MAX_INVALID_SHARE,
  EXIT_LIST_MIN_ENTRIES,
  EXIT_LIST_TIMEOUT_MS,
  EXIT_LIST_URL,
  EXIT_LIST_USER_AGENT,
  parseExitList,
  refreshAnonymizingNetworkList,
  REFRESH_AFTER_MS,
  resetAnonymizingNetworkListForTests,
  RETRY_AFTER_FAILURE_MS,
  STALE_AFTER_MS,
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
function goodListText(): string {
  const list = docAddresses(300).filter((a) => a !== NOT_LISTED);
  if (!list.includes(LISTED)) list.push(LISTED);
  return list.join('\n') + '\n';
}

function textResponse(text: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(text, { status: init.status ?? 200, headers: init.headers });
}

let fetchSpy: ReturnType<typeof vi.fn>;
const T0 = Date.UTC(2026, 11, 1, 9, 0);

beforeEach(() => {
  resetAnonymizingNetworkListForTests();
  h.env.SECURITY_SIGN_IN_NETWORK_FLAG = '';
  h.kept = [];
  reportError.mockClear();
  fetchSpy = vi.fn(async () => textResponse(goodListText()));
  vi.stubGlobal('fetch', fetchSpy);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('parseExitList: strict, all or nothing', () => {
  it('the limits are the agreed ones', () => {
    expect(EXIT_LIST_MIN_ENTRIES).toBe(200);
    expect(EXIT_LIST_MAX_ENTRIES).toBe(20_000);
    expect(EXIT_LIST_MAX_INVALID_SHARE).toBe(0.01);
    expect(EXIT_LIST_MAX_BYTES).toBe(1_000_000);
    expect(EXIT_LIST_TIMEOUT_MS).toBe(5_000);
    expect(STALE_AFTER_MS).toBe(72 * 3_600_000);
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
      // One odd line among the good ones is within the share: dropped, never taken.
      expect(parsed.ok, odd).toBe(true);
      if (parsed.ok) {
        expect(parsed.addresses.size, odd).toBe(250);
        expect(parsed.addresses.has(odd), odd).toBe(false);
      }
    }
  });

  it('too few entries refuses the list', () => {
    expect(parseExitList(docAddresses(199).join('\n'))).toEqual({ ok: false, why: 'too_few' });
    expect(parseExitList('')).toEqual({ ok: false, why: 'too_few' });
  });

  it('too many entries refuses the list (checked with a lower ceiling: the ranges hold 768)', () => {
    expect(
      parseExitList(docAddresses(600).join('\n'), { min: 200, max: 500, invalidShare: 0.01 }),
    ).toEqual({ ok: false, why: 'too_many' });
  });
});

describe('the fetch: one fixed address, hardened', () => {
  it('GET of the fixed https address, redirects refused, no cookies, a plain agent naming nobody', async () => {
    const result = await refreshAnonymizingNetworkList();
    expect(result).toEqual({ ok: true, entries: 301 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]! as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe(EXIT_LIST_URL);
    expect(new URL(url).protocol).toBe('https:');
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers['user-agent']).toBe(EXIT_LIST_USER_AGENT);
    expect(EXIT_LIST_USER_AGENT).not.toMatch(/@|https?:|stockpilot|\.com/i);
  });

  it('an answer that was redirected, or came from another host, is refused and the list is not taken', async () => {
    const moved = textResponse(goodListText());
    Object.defineProperty(moved, 'redirected', { value: true });
    fetchSpy.mockResolvedValueOnce(moved);
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'redirected' });

    vi.setSystemTime(T0 + RETRY_AFTER_FAILURE_MS + 1);
    const elsewhere = textResponse(goodListText());
    Object.defineProperty(elsewhere, 'url', { value: 'https://elsewhere.example.test/list' });
    fetchSpy.mockResolvedValueOnce(elsewhere);
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'redirected' });
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
  });

  it('a redirect fetch itself refuses is a plain failure', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed: redirect mode is set to error'));
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('an answer over the size cap is refused, by its declared length or by what is read', async () => {
    fetchSpy.mockResolvedValueOnce(
      textResponse(goodListText(), { headers: { 'content-length': String(EXIT_LIST_MAX_BYTES + 1) } }),
    );
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'too_large' });

    const big = goodListText() + '\n'.repeat(EXIT_LIST_MAX_BYTES);
    fetchSpy.mockResolvedValueOnce(textResponse(big));
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'too_large' });
  });

  it('a refusal by status is reported with the status only', async () => {
    fetchSpy.mockResolvedValueOnce(textResponse('nope', { status: 503 }));
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'refused' });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]![1]).toEqual({
      tag: 'security.sign-in-network-list',
      level: 'warning',
      extra: { status: 503 },
    });
  });

  it('stops at its time limit and answers timeout', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    fetchSpy.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_ok, bad) => {
          init.signal!.addEventListener('abort', () => bad(new DOMException('aborted', 'AbortError')));
        }),
    );
    const pending = refreshAnonymizingNetworkList();
    await vi.advanceTimersByTimeAsync(EXIT_LIST_TIMEOUT_MS + 1);
    expect(await pending).toEqual({ ok: false, reason: 'timeout' });
  });

  it('one load at a time: a second caller shares the first one', async () => {
    const a = refreshAnonymizingNetworkList();
    const b = refreshAnonymizingNetworkList();
    expect(a).toBe(b);
    await a;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('the list in hand: kept on failure, not trusted when old', () => {
  it('a failed refresh keeps the last good list', async () => {
    await refreshAnonymizingNetworkList();
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    for (const failure of [
      () => fetchSpy.mockResolvedValueOnce(textResponse('nope', { status: 500 })),
      () => fetchSpy.mockResolvedValueOnce(textResponse('<html>not a list</html>')),
      () => fetchSpy.mockRejectedValueOnce(new Error('made-up network failure')),
    ]) {
      failure();
      const result = await refreshAnonymizingNetworkList();
      expect(result.ok).toBe(false);
      expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    }
  });

  it('a list older than its refresh age is still used, and a background refresh is started', async () => {
    await refreshAnonymizingNetworkList();
    fetchSpy.mockClear();
    vi.setSystemTime(T0 + REFRESH_AFTER_MS + 1);
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    expect(h.kept).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await h.kept[0];
  });

  it('a list older than 72 hours is not trusted: no match until a load succeeds', async () => {
    await refreshAnonymizingNetworkList();
    vi.setSystemTime(T0 + STALE_AFTER_MS + 1);
    fetchSpy.mockResolvedValueOnce(textResponse('nope', { status: 500 }));
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    await h.kept[0];
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
  });

  it('after a failed load, this instance waits before trying again', async () => {
    fetchSpy.mockResolvedValueOnce(textResponse('nope', { status: 500 }));
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    await h.kept[0];
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + RETRY_AFTER_FAILURE_MS + 1);
    anonymizingNetworkLookup(LISTED);
    await h.kept[h.kept.length - 1];
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });
});

describe('the lookup at sign-in', () => {
  it('match and no match, by set membership', async () => {
    await refreshAnonymizingNetworkList();
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
    expect(anonymizingNetworkLookup(`::ffff:${LISTED}`)).toBe('match');
    expect(anonymizingNetworkLookup(NOT_LISTED)).toBe('no_match');
    expect(anonymizingNetworkLookup('2001:db8::7')).toBe('no_match');
    expect(anonymizingNetworkLookup(null)).toBe('no_match');
    expect(anonymizingNetworkLookup('unknown')).toBe('no_match');
  });

  it('no list yet: answers unknown at once, synchronously, and starts the load in the background without waiting for it', () => {
    // A fetch that never answers: if the lookup waited on it, it would never return.
    fetchSpy.mockImplementation(() => new Promise(() => undefined));
    const answer = anonymizingNetworkLookup(LISTED);
    expect(answer).toBe('unknown');
    expect(answer).not.toBeInstanceOf(Promise);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(h.kept).toHaveLength(1);
    // A second sign-in meanwhile starts no second load.
    expect(anonymizingNetworkLookup(LISTED)).toBe('unknown');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('switched off: no load, no fetch, every answer off; the cron step answers off', async () => {
    h.env.SECURITY_SIGN_IN_NETWORK_FLAG = 'OFF';
    expect(anonymizingNetworkLookup(LISTED)).toBe('off');
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'off' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.kept).toHaveLength(0);
  });

  it('any other value of the switch leaves it on', async () => {
    h.env.SECURITY_SIGN_IN_NETWORK_FLAG = 'on';
    await refreshAnonymizingNetworkList();
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });
});
