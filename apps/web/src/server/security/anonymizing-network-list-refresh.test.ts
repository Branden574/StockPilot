// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The daily cron's refresh, the one caller of the list's source: a hardened
 * fetch of one fixed address, the same strict parse, then one upsert of the
 * stored copy (public.sign_in_network_list, migration 0489) with named
 * columns. A list that fails is not stored. A missing table answers no_store.
 *
 * Every address here is from the documentation ranges. Nothing reaches the
 * network: fetch is a spy.
 */

type UpsertAnswer = { error: unknown } | 'throw';

const h = vi.hoisted(() => ({
  env: { SECURITY_SIGN_IN_NETWORK_FLAG: '' as string },
  upserts: [] as Array<{ table: string; row: Record<string, unknown>; options: unknown }>,
  upsertAnswer: { error: null } as UpsertAnswer,
}));
vi.mock('@/lib/env', () => ({ env: h.env }));
const reportError = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/lib/defer', () => ({ keepAlive: () => undefined }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      upsert: (row: Record<string, unknown>, options: unknown) => {
        h.upserts.push({ table, row, options });
        const answer = h.upsertAnswer;
        if (answer === 'throw') return Promise.reject(new Error('made-up outage'));
        return Promise.resolve(answer);
      },
      // The instance-side read: the cron's instance also takes the list in hand.
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  }),
}));

import { anonymizingNetworkLookup, EXIT_LIST_MAX_BYTES, resetAnonymizingNetworkListForTests } from './anonymizing-network-list';
import {
  EXIT_LIST_TIMEOUT_MS,
  EXIT_LIST_URL,
  EXIT_LIST_USER_AGENT,
  refreshAnonymizingNetworkList,
  resetAnonymizingNetworkListRefreshForTests,
} from './anonymizing-network-list-refresh';

function docAddresses(n: number): string[] {
  const prefixes = ['192.0.2', '198.51.100', '203.0.113'];
  const out: string[] = [];
  for (const p of prefixes) {
    for (let i = 0; i < 256 && out.length < n; i += 1) out.push(`${p}.${i}`);
  }
  return out;
}

const LISTED = '203.0.113.7';
function goodListText(): string {
  const list = docAddresses(300);
  list.push(LISTED);
  return list.join('\n') + '\n';
}

function textResponse(text: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(text, { status: init.status ?? 200, headers: init.headers });
}

let fetchSpy: ReturnType<typeof vi.fn>;
const T0 = Date.UTC(2026, 11, 1, 9, 0);

beforeEach(() => {
  resetAnonymizingNetworkListForTests();
  resetAnonymizingNetworkListRefreshForTests();
  h.env.SECURITY_SIGN_IN_NETWORK_FLAG = '';
  h.upserts = [];
  h.upsertAnswer = { error: null };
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

describe('the fetch: one fixed address, hardened', () => {
  it('GET of the fixed https address, redirects refused, no cookies, a plain agent naming nobody', async () => {
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: true, entries: 301 });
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

  it('an answer that was redirected, or came from another host, is refused and nothing is stored', async () => {
    const moved = textResponse(goodListText());
    Object.defineProperty(moved, 'redirected', { value: true });
    fetchSpy.mockResolvedValueOnce(moved);
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'redirected' });

    const elsewhere = textResponse(goodListText());
    Object.defineProperty(elsewhere, 'url', { value: 'https://elsewhere.example.test/list' });
    fetchSpy.mockResolvedValueOnce(elsewhere);
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'redirected' });
    expect(h.upserts).toEqual([]);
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
    fetchSpy.mockResolvedValueOnce(textResponse(goodListText() + '\n'.repeat(EXIT_LIST_MAX_BYTES)));
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'too_large' });
    expect(h.upserts).toEqual([]);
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

  it('a list that fails the parse is not stored', async () => {
    fetchSpy.mockResolvedValueOnce(textResponse('<html>not a list</html>'));
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'unusable' });
    expect(h.upserts).toEqual([]);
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

  it('one run at a time: a second caller shares the first one', async () => {
    const a = refreshAnonymizingNetworkList();
    const b = refreshAnonymizingNetworkList();
    expect(a).toBe(b);
    await a;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('the store: one upsert of the one row, named columns', () => {
  it('writes the checked addresses, their count, when fetched and when written', async () => {
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: true, entries: 301 });
    expect(h.upserts).toHaveLength(1);
    const { table, row, options } = h.upserts[0]!;
    expect(table).toBe('sign_in_network_list');
    expect(options).toEqual({ onConflict: 'id' });
    expect(Object.keys(row).sort()).toEqual(['addresses', 'entries', 'fetched_at', 'id', 'updated_at']);
    expect(row.id).toBe(true);
    expect(row.entries).toBe(301);
    expect(row.fetched_at).toBe(new Date(T0).toISOString());
    expect((row.addresses as string).split('\n')).toHaveLength(301);
    expect((row.addresses as string).split('\n')).toContain(LISTED);
    // The cron's own instance takes the checked list in hand too.
    expect(anonymizingNetworkLookup(LISTED)).toBe('match');
  });

  it.each(['PGRST205', '42P01'])(
    'the table not there yet (%s): a plain no_store, one info line per instance',
    async (code) => {
      h.upsertAnswer = { error: { code, message: 'relation does not exist' } };
      expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'no_store' });
      expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'no_store' });
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError.mock.calls[0]![1]).toEqual({ tag: 'security.sign-in-network-list', level: 'info' });
    },
  );

  it('any other store failure, or a throw, is store_failed, reported as a warning', async () => {
    h.upsertAnswer = { error: { code: '57014', message: 'timeout' } };
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'store_failed' });
    h.upsertAnswer = 'throw';
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'store_failed' });
    expect(reportError.mock.calls.map((c) => (c[1] as { level: string }).level)).toEqual(['warning', 'warning']);
  });

  it('switched off: no fetch, no store, the cron step answers off', async () => {
    h.env.SECURITY_SIGN_IN_NETWORK_FLAG = 'off';
    expect(await refreshAnonymizingNetworkList()).toEqual({ ok: false, reason: 'off' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.upserts).toEqual([]);
  });
});
