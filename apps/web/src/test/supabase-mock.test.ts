import { describe, expect, it } from 'vitest';

import {
  callArgs,
  countedLikePostgrest,
  inFilters,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from './supabase-mock';

describe('makeSupabaseStub function results', () => {
  it('hands a function result the chain being resolved', async () => {
    const calls: MockCall[] = [];
    const stub = makeSupabaseStub({
      'items.select': (call) => {
        calls.push(call);
        const [, values] = inFilters(call)[0] ?? ['', []];
        return { data: (values as string[]).map((id) => ({ id })), error: null };
      },
    });
    const { data } = await stub.client
      .from('items')
      .select('id')
      .eq('organization_id', 'org')
      .in('id', ['a', 'b'])
      .range(0, 999);
    expect(data).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(calls[0]?.table).toBe('items');
    expect(calls[0]?.op).toBe('select');
    expect(calls[0]?.methods).toEqual(['select', 'eq', 'in', 'range']);
    expect(callArgs(calls[0] as MockCall, 'range')).toEqual([0, 999]);
  });

  it('reports the write op and still serves zero-argument function results', async () => {
    const seen: string[] = [];
    const stub = makeSupabaseStub({
      'items.update': (call) => {
        seen.push(call.op);
        return { data: null, error: null };
      },
      'items.select': () => ({ data: [{ id: 'x' }], error: null }),
    });
    await stub.client.from('items').update({ a: 1 }).in('id', ['a']);
    const { data } = await stub.client.from('items').select('id').maybeSingle();
    expect(seen).toEqual(['update']);
    expect(data).toEqual({ id: 'x' });
  });
});

describe('servedLikePostgrest', () => {
  const rows = [
    { id: 'c', org: 'o1', n: 3, gone: null, flag: false },
    { id: 'a', org: 'o1', n: 1, gone: null, flag: true },
    { id: 'b', org: 'o2', n: 2, gone: null, flag: false },
    { id: 'd', org: 'o1', n: 0, gone: '2026-01-01', flag: false },
  ];

  it('applies the query\'s own filters, order and window', async () => {
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(rows) });
    const { data } = await stub.client
      .from('items')
      .select('id')
      .eq('org', 'o1')
      .is('gone', null)
      .gt('n', 0)
      .order('id', { ascending: true })
      .range(0, 999);
    expect((data as Array<{ id: string }>).map((r) => r.id)).toEqual(['a', 'c']);
    const page2 = await stub.client.from('items').select('id').order('id').range(1, 2);
    expect((page2.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['b', 'c']);
    const inList = await stub.client.from('items').select('id').in('id', ['d', 'b']).eq('flag', false);
    expect((inList.data as Array<{ id: string }>).map((r) => r.id).sort()).toEqual(['b', 'd']);
  });

  it('several .order() calls sort like PostgREST order=a,b: the FIRST is the primary key', async () => {
    const due = [
      { id: 'a', next_run_at: '2026-06-18T09:00:00Z' },
      { id: 'b', next_run_at: '2026-06-18T06:00:00Z' },
      { id: 'c', next_run_at: '2026-06-18T06:00:00Z' },
    ];
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(due) });
    const first = await stub.client
      .from('items')
      .select('id')
      .order('next_run_at', { ascending: true })
      .order('id', { ascending: true })
      .range(0, 0);
    // The earliest next_run_at, not the lowest id (re-sorting per call made
    // the last .order() primary and answered 'a').
    expect((first.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['b']);
    const all = await stub.client
      .from('items')
      .select('id')
      .order('next_run_at', { ascending: false })
      .order('id', { ascending: false })
      .range(0, 999);
    expect((all.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['a', 'c', 'b']);
  });

  it('evaluates an .or() logic tree: is, eq, gt, quoted values and a nested and()', async () => {
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(rows) });
    const some = await stub.client
      .from('items')
      .select('id')
      .eq('org', 'o1')
      .or('gone.is.null,id.eq.d')
      .order('id');
    expect((some.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['a', 'c', 'd']);
    // A keyset cursor over uuid ids: after B by id, or B itself only in org o2.
    const [A, B, C] = ['1', '2', '3'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
    const keyed = makeSupabaseStub({
      'items.select': servedLikePostgrest([
        { id: A, org: 'o1' },
        { id: B, org: 'o2' },
        { id: C, org: 'o1' },
      ]),
    });
    const keyset = await keyed.client
      .from('items')
      .select('id')
      .or(`id.gt."${B}",and(id.eq."${B}",org.eq.o2)`)
      .order('id');
    expect((keyset.data as Array<{ id: string }>).map((r) => r.id)).toEqual([B, C]);
    // Two .or() calls both apply (PostgREST ANDs them).
    const both = await stub.client
      .from('items')
      .select('id')
      .or('id.eq.a,id.eq.b')
      .or('org.eq.o2')
      .order('id');
    expect((both.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['b']);
  });

  it('compares in an .or() by type: numbers as numbers, timestamps as times', async () => {
    const stub = makeSupabaseStub({
      'q.select': servedLikePostgrest([
        { id: 'x', qty: 9, at: '2026-08-24T20:00:00+00:00' },
        { id: 'y', qty: 12, at: '2026-08-24T21:00:00+00:00' },
      ]),
    });
    // '9' > '10' as text; 9 < 10 as the number it is.
    const gt = await stub.client.from('q').select('id').or('qty.gt.10').order('id');
    expect((gt.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['y']);
    const lt = await stub.client.from('q').select('id').or('qty.lt.10').order('id');
    expect((lt.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
    // PostgREST's +00:00 against a toISOString() Z value: the same instant.
    const at = await stub.client
      .from('q')
      .select('id')
      .or('at.lte."2026-08-24T20:30:00.000Z"')
      .order('id');
    expect((at.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
    const same = await stub.client.from('q').select('id').or('at.eq."2026-08-24T20:00:00.000Z"');
    expect((same.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
  });

  it('refuses an .or() comparison it cannot make the way the database would', async () => {
    const stub = makeSupabaseStub({
      'q.select': servedLikePostgrest([{ id: 'x', qty: 9, name: 'Blue Pen', at: '2026-08-24T20:00:00Z' }]),
    });
    const run = (filter: string) =>
      Promise.resolve().then(() => stub.client.from('q').select('id').or(filter));
    await expect(run('qty.gt.ten')).rejects.toThrow(/cannot compare/);
    await expect(run('name.gt.Apple')).rejects.toThrow(/cannot compare/); // collation order
    await expect(run('at.lt.tomorrow')).rejects.toThrow(/cannot compare/);
    await expect(run('name.eq."Blue\\ Pen"')).rejects.toThrow(/cannot compare/);
    // Text is ordered only uuid against uuid: a lower-case word, or other
    // hyphenated text, may sort differently under the column's collation.
    const words = makeSupabaseStub({
      'w.select': servedLikePostgrest([{ id: 'x', code: 'a-c', word: 'b', on: false }]),
    });
    const ask = (filter: string) =>
      Promise.resolve().then(() => words.client.from('w').select('id').or(filter));
    await expect(ask('code.gt.ab')).rejects.toThrow(/cannot compare/);
    await expect(ask('word.lt.c')).rejects.toThrow(/cannot compare/);
    // A boolean: eq and neq only (false < true, which a 0/1 answer cannot say).
    await expect(ask('on.lt.true')).rejects.toThrow(/cannot compare/);
    await expect(ask('on.gt.true')).rejects.toThrow(/cannot compare/);
    const off = await words.client.from('w').select('id').or('on.eq.false');
    expect((off.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
    const notOn = await words.client.from('w').select('id').or('on.neq.true');
    expect((notOn.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
    const word = await words.client.from('w').select('id').or('word.neq.c,code.eq.a-c');
    expect((word.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
    // Equality on text is fine.
    const eq = await stub.client.from('q').select('id').or('name.eq."Blue Pen"');
    expect((eq.data as Array<{ id: string }>).map((r) => r.id)).toEqual(['x']);
  });

  it('refuses a filter it cannot evaluate rather than ignoring it', async () => {
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(rows) });
    await expect(
      Promise.resolve().then(() => stub.client.from('items').select('id').or('a.like.1*,b.eq.2')),
    ).rejects.toThrow(/cannot evaluate the \.or\(\) term a\.like\.1\*/);
  });

  it('evaluates .not(col, "is", null): keeps only the rows whose col is set (an archived-only list)', async () => {
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(rows) });
    const { data } = await stub.client
      .from('items')
      .select('id')
      .eq('org', 'o1')
      .not('gone', 'is', null)
      .order('id')
      .range(0, 999);
    expect((data as Array<{ id: string }>).map((r) => r.id)).toEqual(['d']);
  });

  it('still refuses any other .not() rather than ignoring it', async () => {
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(rows) });
    await expect(
      Promise.resolve().then(() => stub.client.from('items').select('id').not('n', 'eq', 1)),
    ).rejects.toThrow(/cannot evaluate \.not\(n, eq, 1\)/);
    await expect(
      Promise.resolve().then(() => stub.client.from('items').select('id').not('gone', 'is', true)),
    ).rejects.toThrow(/cannot evaluate \.not\(gone, is, true\)/);
  });

  it('evaluates .not(col, "is", null) through .maybeSingle(), as a point read asks', async () => {
    const stub = makeSupabaseStub({ 'items.select': servedLikePostgrest(rows) });
    const one = await stub.client
      .from('items')
      .select('id')
      .eq('org', 'o1')
      .not('gone', 'is', null)
      .maybeSingle();
    expect(one.data).toEqual(expect.objectContaining({ id: 'd' }));
    const none = await stub.client
      .from('items')
      .select('id')
      .eq('org', 'o2')
      .not('gone', 'is', null)
      .maybeSingle();
    expect(none.data).toBeNull();
  });
});

describe('countedLikePostgrest', () => {
  // 1500 rows: past the 1000 rows one response may carry.
  const rows = Array.from({ length: 1500 }, (_, i) => ({
    id: `r${String(i).padStart(4, '0')}`,
    org: i % 3 === 0 ? 'o2' : 'o1',
    gone: i % 5 === 0 ? '2026-01-01' : null,
  }));

  it("answers a head count with the number of rows the query's filters keep, past 1000", async () => {
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(rows) });
    const all = await stub.client.from('items').select('id', { count: 'exact', head: true });
    expect(all).toEqual({ data: null, error: null, count: 1500 });
    const o1 = await stub.client
      .from('items')
      .select('id', { count: 'exact', head: true })
      .eq('org', 'o1');
    expect(o1.count).toBe(rows.filter((r) => r.org === 'o1').length);
    const live = await stub.client
      .from('items')
      .select('id', { count: 'exact', head: true })
      .eq('org', 'o1')
      .is('gone', null)
      .in('id', ['r0001', 'r0002', 'r0005', 'r0010']);
    // r0001 and r0002 are o1 and live; r0005 and r0010 are gone.
    expect(live.count).toBe(2);
  });

  it('serves a select without a head count like servedLikePostgrest', async () => {
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(rows) });
    const { data } = await stub.client.from('items').select('id').order('id').range(0, 999);
    expect(data).toHaveLength(1000);
  });

  it('answers a counted read with its window and the total before the window', async () => {
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(rows) });
    const res = await stub.client
      .from('items')
      .select('id', { count: 'exact' })
      .eq('org', 'o1')
      .order('id')
      .range(900, 999);
    const total = rows.filter((r) => r.org === 'o1').length;
    expect(res.count).toBe(total);
    expect(res.data).toHaveLength(100);
    expect(res.error).toBeNull();
  });

  it('refuses a counted window that starts past the total with PGRST103, as PostgREST does', async () => {
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(rows) });
    const past = await stub.client
      .from('items')
      .select('id', { count: 'exact' })
      .order('id')
      .range(1600, 1699);
    expect(past.data).toBeNull();
    expect(past.error?.code).toBe('PGRST103');
  });

  it('answers a counted window that starts exactly at the total with no rows and the count', async () => {
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(rows) });
    const at = await stub.client
      .from('items')
      .select('id', { count: 'exact' })
      .order('id')
      .range(1500, 1599);
    expect(at).toEqual({ data: [], error: null, count: 1500 });
  });

  it('evaluates an ilike term of an .or(), case ignored', async () => {
    const named = [
      { id: 'a', name: 'Alpha Cleats', brand: null },
      { id: 'b', name: 'Beta', brand: 'ALPHA co' },
      { id: 'c', name: 'Gamma', brand: 'Other' },
    ];
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(named) });
    const { data } = await stub.client
      .from('items')
      .select('id')
      .or('name.ilike.%alpha%,brand.ilike.%alpha%')
      .order('id');
    expect((data as Array<{ id: string }>).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('throws on a method it cannot count', () => {
    const stub = makeSupabaseStub({ 'items.select': countedLikePostgrest(rows) });
    expect(() =>
      stub.client
        .from('items')
        .select('id', { count: 'exact', head: true })
        .gt('id', 'r1')
        .then(() => {}),
    ).toThrow(/cannot evaluate \.gt\(\)/);
  });
});
