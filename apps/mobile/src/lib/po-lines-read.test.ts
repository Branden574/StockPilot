import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readPoLines } from './po-lines-read';

/**
 * A fake data API: one table of N lines, answers at most 1,000 rows a window
 * (the server's max_rows), honours order(id) and range(from, to).
 */
function fakeClient(total: number, opts: { failWindow?: number; calls?: string[] } = {}) {
  const rows = Array.from({ length: total }, (_, i) => ({
    id: `line-${String(i + 1).padStart(6, '0')}`,
    quantity_ordered: 1,
  }));
  let windows = 0;
  const chain = {
    eq(col: string, value: unknown) {
      opts.calls?.push(`eq ${col} ${String(value)}`);
      return chain;
    },
    order(col: string) {
      opts.calls?.push(`order ${col}`);
      return chain;
    },
    range(from: number, to: number) {
      windows += 1;
      opts.calls?.push(`range ${from}-${to}`);
      if (opts.failWindow === windows) {
        return Promise.resolve({ data: null, error: { message: 'canceling statement' }, status: 500 });
      }
      return Promise.resolve({ data: rows.slice(from, Math.min(to, from + 999) + 1), error: null });
    },
  };
  return {
    from(table: string) {
      opts.calls?.push(`from ${table}`);
      return { select: () => chain };
    },
  };
}

describe('readPoLines reads every line of the order, however many', () => {
  for (const n of [0, 1, 999, 1000, 1001, 1203, 2000, 2001]) {
    it(`${n} lines: all ${n}, once each, in id order`, async () => {
      const out = await readPoLines(fakeClient(n), 'po-1');
      expect(out.ok).toBe(true);
      if (!out.ok) return;
      expect(out.lines).toHaveLength(n);
      expect(new Set(out.lines.map((l) => (l as { id: string }).id)).size).toBe(n);
      const ids = out.lines.map((l) => (l as { id: string }).id);
      expect([...ids].sort()).toEqual(ids);
    });
  }

  it('an order of exactly 1,000 lines costs one more read to find the end, not a silent stop', async () => {
    const calls: string[] = [];
    await readPoLines(fakeClient(1000, { calls }), 'po-1');
    expect(calls.filter((c) => c.startsWith('range'))).toEqual(['range 0-999', 'range 1000-1999']);
  });

  it('reads this order only, from purchase_order_items, ordered by id', async () => {
    const calls: string[] = [];
    await readPoLines(fakeClient(3, { calls }), 'po-7');
    expect(calls).toContain('from purchase_order_items');
    expect(calls).toContain('eq purchase_order_id po-7');
    expect(calls).toContain('order id');
  });

  it('a page that fails fails the whole read: never the first page standing for the order', async () => {
    const out = await readPoLines(fakeClient(2500, { failWindow: 2 }), 'po-1');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toContain('canceling statement');
  });

  it('an order too big to load on the phone says so, not a short list', async () => {
    const out = await readPoLines(fakeClient(20_001), 'po-1');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.message).toMatch(/Too many rows/);
  });

  it('a rejected request is a failure with words, never an empty list', async () => {
    const client = {
      from: () => ({
        select: () => ({
          eq() { return this; },
          order() { return this; },
          range: () => Promise.reject(new Error('Network request failed')),
        }),
      }),
    };
    const out = await readPoLines(client as never, 'po-1');
    expect(out).toEqual({ ok: false, message: 'Network request failed' });
  });
});

describe('po/[id].tsx wiring', () => {
  const screen = readFileSync(path.resolve(__dirname, '../../app/po/[id].tsx'), 'utf8');
  it('reads the lines through readPoLines, no bare read of purchase_order_items', () => {
    expect(screen).toMatch(/readPoLines\(supabase, id\)/);
    expect(screen).not.toMatch(/\.from\('purchase_order_items'\)/);
  });
  it('a failed read shows the load error, never a short list as the whole order', () => {
    expect(screen).toMatch(/const linesErr = linesRead\.ok \? null : \{ message: linesRead\.message \};/);
    expect(screen).toMatch(/if \(poErr \|\| linesErr\) \{\s*setLoadError\(/);
  });
});
