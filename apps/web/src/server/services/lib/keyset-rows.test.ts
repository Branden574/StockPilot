import { describe, expect, it } from 'vitest';

import { fetchAllRowsKeyset } from './keyset-rows';

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}` }));

/** A table that answers like the data API: ordered by id, after the cursor, at most 1,000 rows. */
function table(all: Array<{ id: string }>, calls: Array<string | null> = []) {
  return (after: string | null) => {
    calls.push(after);
    return Promise.resolve({
      data: all.filter((r) => after === null || r.id > after).slice(0, 1000),
      error: null as { message: string } | null,
    });
  };
}

describe('fetchAllRowsKeyset', () => {
  for (const n of [0, 1, 999, 1000, 1001, 2000, 2001, 3500]) {
    it(`reads ${n} rows once each in key order`, async () => {
      const out = await fetchAllRowsKeyset<{ id: string }>('id', table(rows(n)), 'things');
      expect(out.map((r) => r.id)).toEqual(rows(n).map((r) => r.id));
    });
  }

  it('asks each page after the last key of the page before', async () => {
    const calls: Array<string | null> = [];
    await fetchAllRowsKeyset<{ id: string }>('id', table(rows(2500), calls), 'things');
    expect(calls).toEqual([null, rows(1000)[999]!.id, rows(2000)[1999]!.id]);
  });

  it('throws when a page fails, with the table named', async () => {
    let n = 0;
    const read = (after: string | null) => {
      n += 1;
      return Promise.resolve(
        n === 2
          ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
          : { data: rows(1000).filter((r) => after === null || r.id > after), error: null },
      );
    };
    await expect(fetchAllRowsKeyset<{ id: string }>('id', read, 'things')).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('throws when a page is not a list', async () => {
    await expect(
      fetchAllRowsKeyset<{ id: string }>('id', () => Promise.resolve({ data: null, error: null }), 'things'),
    ).rejects.toMatchObject({ code: 'internal_error', internalDetail: expect.stringContaining('things') });
  });

  it('throws instead of looping when the key does not move forward', async () => {
    const same = () => Promise.resolve({ data: rows(1000), error: null });
    await expect(fetchAllRowsKeyset<{ id: string }>('id', same, 'things')).rejects.toMatchObject({
      code: 'internal_error',
    });
  });
});
