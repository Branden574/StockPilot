import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { screenCallback, stateInitializer } from './__fixtures__/screen-functions';
import { createSequenceGuard } from './debounced-list-load';
import { profileFromEmbed, resolveRequesterLabel } from './requester-label';
import { orderExchangeChip } from './returns-view';

vi.mock('./db', () => ({ getMeta: vi.fn(), setMeta: vi.fn() }));
vi.mock('./api', () => ({ api: vi.fn() }));

/**
 * THE ORDERS LIST OFFERS "Load more (N remaining)" PAST ITS FIRST 100 (B20).
 *
 * The list read stopped at 100 rows with no way to see the rest. It now reads
 * a page at a time with an exact count, and a button under the last row reads
 * the next page. A page keeps every protection the list's read has: it is
 * dropped when a newer read started, or when the account, the organization
 * or the approver filter changed while it was out; a second tap while a page
 * is out sends nothing; a failed page keeps the rows in hand and says so with
 * the sentence the list already has.
 *
 * The behaviour tests run the screen's own `load` and `loadMore`, compiled
 * from src/screens/orders.tsx.
 */

const FILE = 'src/screens/orders.tsx';
const ORG = '0c000000-0000-0000-0000-0000000000c1';
const ME = '0d000000-0000-0000-0000-0000000000d1';

const orderRow = (n: number) => ({
  id: `0e000000-0000-0000-0000-${String(n).padStart(12, '0')}`,
  order_number: 100 + n,
  status: 'pending_approval',
  requester_name: null,
  requester_email: null,
  requester_user_id: ME,
  requester_org_label: null,
  approved_at: null,
  delivered_at: null,
  created_at: '2026-11-02T18:00:00Z',
  replacement_for_return_id: null,
  fulfillment_type: 'delivery',
  warehouse: { name: 'A warehouse' },
  requester: null,
  lines: [],
});
const TOTAL = 250;
const ALL = Array.from({ length: TOTAL }, (_, i) => orderRow(i + 1));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The list's client: answers the requested range of ALL after `hold`, with the exact count. */
function client(opts?: { hold?: Promise<void>; fail?: boolean }) {
  const ranges: [number, number][] = [];
  const selects: unknown[] = [];
  return {
    ranges,
    selects,
    from(_table: string) {
      let range: [number, number] = [0, 99];
      const chain = {
        select: (_cols: string, options?: unknown) => {
          selects.push(options);
          return chain;
        },
        neq: () => chain,
        in: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        range: (from: number, to: number) => {
          range = [from, to];
          ranges.push(range);
          return chain;
        },
        then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
          (async () => {
            await opts?.hold;
            if (opts?.fail) return { data: null, count: null, error: { message: 'down' } };
            return { data: ALL.slice(range[0], range[1] + 1), count: TOTAL, error: null };
          })().then(ok, fail),
      };
      return chain;
    },
  };
}

/** The screen's state, its `load` and its `loadMore`, built per render. */
function ordersList() {
  const state = {
    rows: [] as { id: string }[],
    total: 0,
    loading: true,
    failed: false,
    loadingMore: false,
  };
  const loads = stateInitializer<() => ReturnType<typeof createSequenceGuard>>(FILE, 'loads', {
    createSequenceGuard,
  })();
  const pageOut = { current: false };
  const scopeRef = { current: `${ORG}|${ME}|true` };
  function render(c: ReturnType<typeof client>, scopeKey = `${ORG}|${ME}|true`) {
    const load = screenCallback<(from?: number) => Promise<void>>(FILE, 'load', {
      orgId: ORG,
      userId: ME,
      canApprove: true,
      permissionsRead: true,
      loads,
      scopeKey,
      scopeRef,
      ORDERS_PAGE: 100,
      supabase: c,
      unsettledSendsOnDevice: async () => 0,
      setUnconfirmed: () => undefined,
      setFailed: (v: boolean) => {
        state.failed = v;
      },
      setLoading: (v: boolean) => {
        state.loading = v;
      },
      setTotal: (v: number) => {
        state.total = v;
      },
      setRows: (v: unknown) => {
        state.rows =
          typeof v === 'function'
            ? (v as (p: { id: string }[]) => { id: string }[])(state.rows)
            : (v as { id: string }[]);
      },
      resolveRequesterLabel,
      profileFromEmbed,
      orderExchangeChip,
    });
    const rowCount = state.rows.length;
    const loadMore = screenCallback<() => Promise<void>>(FILE, 'loadMore', {
      load,
      pageOut,
      rows: state.rows,
      setLoadingMore: (v: boolean) => {
        state.loadingMore = v;
      },
    });
    return { load, loadMore, rowCount };
  }
  return { state, render, loads, scopeRef, pageOut };
}

describe('the Orders list reads a page at a time and offers the rest', () => {
  it('the first read is 100 rows with an exact count, and the rest is the count less the rows in hand', async () => {
    const list = ordersList();
    const c = client();
    await list.render(c).load();
    expect(c.ranges).toEqual([[0, 99]]);
    expect(c.selects).toEqual([{ count: 'exact' }]);
    expect(list.state.rows).toHaveLength(100);
    expect(list.state.total).toBe(TOTAL);
  });

  it('the next page starts after the rows in hand, joins them, and never repeats a row', async () => {
    const list = ordersList();
    await list.render(client()).load();
    const c = client();
    await list.render(c).loadMore();
    expect(c.ranges).toEqual([[100, 199]]);
    expect(list.state.rows).toHaveLength(200);
    // A page that overlaps the rows in hand (an order was placed meanwhile) adds no duplicate.
    const overlap = client();
    const view = list.render(overlap);
    await view.load(150);
    expect(new Set(list.state.rows.map((r) => r.id)).size).toBe(list.state.rows.length);
  });

  it('a second tap while a page is out sends nothing (mutation: the guard taken out)', async () => {
    const list = ordersList();
    await list.render(client()).load();
    const hold = deferred();
    const c = client({ hold: hold.promise });
    const view = list.render(c);
    const first = view.loadMore();
    await view.loadMore();
    expect(c.ranges).toEqual([[100, 199]]);
    hold.resolve();
    await first;
    expect(list.state.rows).toHaveLength(200);
    expect(list.pageOut.current).toBe(false);
    expect(list.state.loadingMore).toBe(false);
  });

  it('a page that answers after a newer read started is dropped (mutation: the sequence check)', async () => {
    const list = ordersList();
    await list.render(client()).load();
    const hold = deferred();
    const view = list.render(client({ hold: hold.promise }));
    const page = view.loadMore();
    await list.render(client()).load();
    hold.resolve();
    await page;
    expect(list.state.rows).toHaveLength(100);
  });

  it('a page that answers after the account, organization or filter changed is dropped (mutation: the scope check)', async () => {
    const list = ordersList();
    await list.render(client()).load();
    const hold = deferred();
    const view = list.render(client({ hold: hold.promise }));
    const page = view.loadMore();
    // The effect that keeps the scope current runs for the new account.
    list.scopeRef.current = `${ORG}|other-user|true`;
    hold.resolve();
    await page;
    expect(list.state.rows).toHaveLength(100);
    expect(list.state.failed).toBe(false);
  });

  it('a failed page keeps the rows in hand and says the read failed', async () => {
    const list = ordersList();
    await list.render(client()).load();
    await list.render(client({ fail: true })).loadMore();
    expect(list.state.rows).toHaveLength(100);
    expect(list.state.failed).toBe(true);
    expect(list.pageOut.current).toBe(false);
    // Tapping again reads the same page and clears the failure.
    await list.render(client()).loadMore();
    expect(list.state.rows).toHaveLength(200);
    expect(list.state.failed).toBe(false);
  });
});

const SOURCE = readFileSync(path.resolve(__dirname, '../..', FILE), 'utf8');
const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const flat = code.replace(/\s+/g, ' ');

describe('wiring: the Orders list button', () => {
  it('says "Load more (N remaining)" under the last row, only while rows remain', () => {
    expect(flat).toContain('const remaining = Math.max(0, total - rows.length);');
    expect(code).toContain('Load more ({remaining} remaining)');
    expect(flat).toContain('accessibilityLabel={`Load more (${remaining} remaining)`}');
    expect(flat).toContain('i === rows.length - 1 && remaining > 0');
  });

  it('keeps the scope current from an effect, so a page out can tell the filter changed', () => {
    expect(flat).toContain('const scopeKey = `${orgId}|${userId}|${canApprove}`;');
    expect(flat).toMatch(/React\.useEffect\(\(\) => \{ scopeRef\.current = scopeKey; \}, \[scopeKey\]\);/);
  });

  it('reads the page by range with an exact count, never a fixed limit', () => {
    expect(code).toContain("{ count: 'exact' }");
    expect(code).toContain('.range(from, from + ORDERS_PAGE - 1)');
    expect(code).not.toContain('.limit(100)');
  });
});
