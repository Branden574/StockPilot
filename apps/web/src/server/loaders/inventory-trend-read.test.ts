import { describe, expect, it } from 'vitest';

import { readAllTrendRows, TREND_ROW_CEILING, TrendReadIncomplete } from './inventory-trend-read';

type Row = { item_id: string; day_index: number; quantity_change: number; move_count: number };

/** `count` aggregate rows in the order the database answers them: item, then day. */
function rows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    item_id: `item-${String(Math.floor(i / 3)).padStart(6, '0')}`,
    day_index: i % 3,
    quantity_change: 1,
    move_count: 1,
  }));
}

/** A window of the rows, as the Data API serves it: at most 1,000 a request. */
function server(all: Row[], log: number[] = []) {
  return async (from: number, to: number) => {
    log.push(from);
    return { data: all.slice(from, Math.min(to, from + 999) + 1), error: null };
  };
}

describe('readAllTrendRows', () => {
  it('reads every row past the 1,000 a single request returns', async () => {
    const all = rows(7331);
    const log: number[] = [];
    const got = await readAllTrendRows(server(all, log));
    expect(got).toHaveLength(7331);
    expect(got).toEqual(all);
    expect(log).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 7000]);
  });

  it('asks for one more page when the last page is exactly full', async () => {
    const log: number[] = [];
    const got = await readAllTrendRows(server(rows(2000), log));
    expect(got).toHaveLength(2000);
    expect(log).toEqual([0, 1000, 2000]);
  });

  it('answers an empty list for no rows', async () => {
    expect(await readAllTrendRows(server([]))).toEqual([]);
  });

  it('reads exactly the ceiling without failing', async () => {
    const got = await readAllTrendRows(server(rows(3000)), 3000);
    expect(got).toHaveLength(3000);
  });

  it('fails when one row more than the ceiling exists, never answering the part it read', async () => {
    await expect(readAllTrendRows(server(rows(3001)), 3000)).rejects.toBeInstanceOf(
      TrendReadIncomplete,
    );
  });

  it('states a ceiling of 50,000 rows', () => {
    expect(TREND_ROW_CEILING).toBe(50_000);
  });

  it('fails when a later page fails', async () => {
    const all = rows(3500);
    const failing = async (from: number, to: number) =>
      from === 2000
        ? { data: null, error: { message: 'page boom' } }
        : server(all)(from, to);
    await expect(readAllTrendRows(failing)).rejects.toThrow(
      'inventory-list trend-buckets rpc failed: page boom',
    );
  });

  it('fails when a page is not a list', async () => {
    await expect(readAllTrendRows(async () => ({ data: null, error: null }))).rejects.toThrow(
      'inventory-list trend-buckets rpc failed',
    );
  });

  it('fails when a row repeats across pages', async () => {
    const all = rows(2500);
    // The second page starts one row early, so the row ending page one comes twice.
    const shifted = async (from: number, to: number) =>
      server(all)(from === 0 ? 0 : from - 1, to);
    await expect(readAllTrendRows(shifted)).rejects.toThrow(
      'inventory-list trend-buckets rows came back out of order',
    );
  });

  it('fails when rows are out of order', async () => {
    const all = rows(10).reverse();
    await expect(readAllTrendRows(server(all))).rejects.toThrow(
      'inventory-list trend-buckets rows came back out of order',
    );
  });
});
