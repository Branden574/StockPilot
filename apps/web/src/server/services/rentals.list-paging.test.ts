import { describe, expect, it } from 'vitest';

import { RENTALS_PAGE_SIZE, RentalsService } from './rentals';

/**
 * The Rentals list reads one page of RENTALS_PAGE_SIZE rows with the exact
 * count of the view, instead of the newest 500 with nothing said about the
 * rest. The stub models the rows PostgREST would hold: a window past the end
 * answers its 416 (code PGRST103), as the real server does.
 */

type Call = { method: string; args: unknown[] };

function makeCtx(totalRows: number, opts: { failRead?: boolean } = {}) {
  const calls: Call[] = [];
  const all = Array.from({ length: totalRows }, (_, i) => ({
    id: `rental-${String(totalRows - i).padStart(4, '0')}`,
    status: 'out',
    lines: [],
  }));
  const supabase = {
    from(table: string) {
      if (table !== 'rentals') throw new Error(`unexpected table ${table}`);
      return {
        select(cols: string, options?: { count?: string; head?: boolean }) {
          calls.push({ method: 'select', args: [cols, options] });
          let window: [number, number] | null = null;
          const self: Record<string, unknown> = {};
          for (const m of ['eq', 'lt', 'is', 'order']) {
            self[m] = (...args: unknown[]) => {
              calls.push({ method: m, args });
              return self;
            };
          }
          self.range = (from: number, to: number) => {
            calls.push({ method: 'range', args: [from, to] });
            window = [from, to];
            return self;
          };
          self.then = (resolve: (v: unknown) => unknown) => {
            if (opts.failRead) {
              return Promise.resolve({ data: null, error: { message: 'boom' }, count: null }).then(
                resolve,
              );
            }
            if (options?.head) {
              return Promise.resolve({ data: null, error: null, count: totalRows }).then(resolve);
            }
            const [from, to] = window ?? [0, totalRows - 1];
            if (from > 0 && from >= totalRows) {
              return Promise.resolve({
                data: null,
                error: { code: 'PGRST103', message: 'Requested range not satisfiable' },
                count: null,
              }).then(resolve);
            }
            return Promise.resolve({
              data: all.slice(from, to + 1),
              error: null,
              count: totalRows,
            }).then(resolve);
          };
          return self;
        },
      };
    },
  };
  const ctx = {
    supabase,
    organizationId: 'org-1',
    userId: 'u1',
    role: 'admin',
    enabledModules: new Set(['rentals']),
  };
  return { ctx: ctx as never, calls };
}

describe('RentalsService.list: pages of 50 with the exact total', () => {
  it('reads the first 50 of 620 and says there are 620', async () => {
    const { ctx, calls } = makeCtx(620);
    const res = await new RentalsService(ctx).list({ status: 'all' });
    expect(RENTALS_PAGE_SIZE).toBe(50);
    expect(res.rentals).toHaveLength(50);
    expect(res.total).toBe(620);
    expect(res.page).toBe(1);
    expect(res.pageSize).toBe(50);
    expect(calls.find((c) => c.method === 'range')?.args).toEqual([0, 49]);
    expect(calls.find((c) => c.method === 'select')?.args[1]).toMatchObject({ count: 'exact' });
  });

  it('page 2 reads rows 51 to 100, and the order ends on id so ties never move between pages', async () => {
    const { ctx, calls } = makeCtx(620);
    const res = await new RentalsService(ctx).list({ page: 2 });
    expect(res.page).toBe(2);
    expect(calls.find((c) => c.method === 'range')?.args).toEqual([50, 99]);
    const orders = calls.filter((c) => c.method === 'order').map((c) => c.args[0]);
    expect(orders).toEqual(['checked_out_at', 'id']);
  });

  it('a page past the end answers the last page and its number, never an empty page', async () => {
    const { ctx } = makeCtx(120);
    const res = await new RentalsService(ctx).list({ page: 9 });
    expect(res.page).toBe(3);
    expect(res.rentals).toHaveLength(20);
    expect(res.total).toBe(120);
  });

  it('a page far past the end costs one count and one row read, at the last page', async () => {
    const { ctx, calls } = makeCtx(120);
    const res = await new RentalsService(ctx).list({ page: 1500 });
    expect(res.page).toBe(3);
    expect(res.total).toBe(120);
    expect(res.rentals).toHaveLength(20);
    const selects = calls.filter((c) => c.method === 'select');
    expect(selects.filter((c) => (c.args[1] as { head?: boolean }).head)).toHaveLength(1);
    expect(selects).toHaveLength(2);
    expect(calls.filter((c) => c.method === 'range').map((c) => c.args)).toEqual([[100, 149]]);
  });

  it('a nonsense page reads page 1', async () => {
    for (const bad of [0, -3, Number.NaN, undefined]) {
      const { ctx } = makeCtx(80);
      const res = await new RentalsService(ctx).list({ page: bad });
      expect(res.page).toBe(1);
    }
  });

  it('a huge page number is capped, so the offset stays bounded', async () => {
    const { ctx, calls } = makeCtx(80);
    await new RentalsService(ctx).list({ page: 9_999_999_999 });
    const first = calls.find((c) => c.method === 'range')?.args[0] as number;
    expect(first).toBeLessThanOrEqual(2_000 * 50);
  });

  it('an empty view is page 1 of 0 rows', async () => {
    const { ctx } = makeCtx(0);
    const res = await new RentalsService(ctx).list({ status: 'cancelled' });
    expect(res).toMatchObject({ rentals: [], total: 0, page: 1 });
  });

  it('a failed read throws', async () => {
    const { ctx } = makeCtx(10, { failRead: true });
    await expect(new RentalsService(ctx).list()).rejects.toMatchObject({ code: 'internal_error' });
  });
});
