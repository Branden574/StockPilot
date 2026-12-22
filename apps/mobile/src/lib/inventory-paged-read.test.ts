import { describe, expect, it } from 'vitest';

import {
  fakePostgrest,
  filterValue,
  inValues,
  rowsServer,
  uuid as fixtureUuid,
} from './__fixtures__/fake-postgrest';
import { IdBatchReadError, IN_FILTER_MAX_VALUES } from './id-batches';
import {
  PAGED_PAGE_ROWS,
  PAGED_PAGE_UNITS,
  PAGED_SENTENCES,
  PagedCursorRefusedError,
  PagedWalkController,
  PagedReadFailedError,
  PagedReadUnavailableError,
  appendDroppingSeen,
  buildPagedFilters,
  parsePagedAnswer,
  pagedShowingLine,
  readItemRowsByIds,
  readPagedFirstPage,
  readPagedPage,
  walkFromFirstPage,
  walkShownState,
  walkMoreArrived,
  walkMoreFailed,
  walkMoreStarted,
  type PagedAnswer,
  type PagedClient,
  type PagedPage,
  type PagedWalk,
} from './inventory-paged-read';

/**
 * THE PHONE'S ITEMS AND BOOKS LISTS PAST THE 1,000-ROW READ (F11-7, step (c) of the keyset ruling).
 *
 * Up to 1,000 rows the screens read exactly as they always did (one request, grouped on the phone). Past it
 * they read pages of 50 units through public.inventory_list_page (migration 0631, live), the member's own
 * client, and add each page under the rows already shown. Made-up data only.
 */

const GENERIC = 'generic-charter';
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const base = {
  view: 'items' as const,
  lifecycle: 'active' as string | null,
  awaitingFirstReceipt: false,
  warehouseId: null as string | null,
  query: '',
  categoryIds: [] as string[],
  locationIds: [] as string[],
  charterIds: [] as string[],
  genericCharterId: GENERIC,
  out: false,
  low: false,
};

describe('buildPagedFilters: the phone own rules as the function keys', () => {
  it('the default Items view is active, not awaiting a first receipt, nothing else', () => {
    const { filters, searchCut } = buildPagedFilters(base);
    expect(filters).toEqual({ status: 'active', awaiting_first_receipt: false });
    expect(searchCut).toBe(false);
  });

  it('Expected has no lifecycle and awaits its first receipt; Archived is archived', () => {
    expect(
      buildPagedFilters({ ...base, lifecycle: null, awaitingFirstReceipt: true }).filters,
    ).toEqual({
      awaiting_first_receipt: true,
    });
    expect(buildPagedFilters({ ...base, lifecycle: 'archived' }).filters).toEqual({
      status: 'archived',
      awaiting_first_receipt: false,
    });
  });

  it('Items search is a word list: every word, cut to 8 words, and says when it cut', () => {
    const one = buildPagedFilters({ ...base, query: '  purple   shirt ' });
    expect(one.filters.search_words).toEqual(['purple', 'shirt']);
    expect(one.searchCut).toBe(false);
    const ten = buildPagedFilters({ ...base, query: 'a b c d e f g h i j' });
    expect(ten.filters.search_words).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(ten.searchCut).toBe(true);
    const long = buildPagedFilters({ ...base, query: 'x'.repeat(200) });
    expect((long.filters.search_words as string[])[0]).toHaveLength(120);
  });

  it('a blank search adds no search key', () => {
    expect(buildPagedFilters({ ...base, query: '   ' }).filters).not.toHaveProperty('search_words');
    expect(buildPagedFilters({ ...base, view: 'books', query: '   ' }).filters).not.toHaveProperty(
      'search',
    );
  });

  it('Books search keeps the phrase the screen reads today: one word is a word, a phrase is the phrase', () => {
    const word = buildPagedFilters({ ...base, view: 'books', query: ' moby ' });
    expect(word.filters.search_words).toEqual(['moby']);
    expect(word.filters).not.toHaveProperty('search');
    const phrase = buildPagedFilters({ ...base, view: 'books', query: 'moby  dick' });
    expect(phrase.filters.search).toBe('moby  dick');
    expect(phrase.filters).not.toHaveProperty('search_words');
    expect(phrase.searchCut).toBe(false);
    // the asterisk is PostgREST's percent sign in ilike, as the screen sends it today
    expect(buildPagedFilters({ ...base, view: 'books', query: 'a\u002Ab c' }).filters.search).toBe(
      'a%b c',
    );
    // cut at the function's limit
    const cut = buildPagedFilters({ ...base, view: 'books', query: `${'a '.repeat(100)}` });
    expect((cut.filters.search as string).length).toBeLessThanOrEqual(120);
  });

  it('Low is the phone rule key; Out is the out-of-stock key; neither together', () => {
    expect(buildPagedFilters({ ...base, low: true }).filters.low_stock_phone).toBe(true);
    expect(buildPagedFilters({ ...base, low: true }).filters).not.toHaveProperty('out_of_stock');
    expect(buildPagedFilters({ ...base, out: true }).filters.out_of_stock).toBe(true);
    expect(buildPagedFilters({ ...base, out: true }).filters).not.toHaveProperty('low_stock_phone');
  });

  it('warehouse, categories, locations and charters are carried; empty lists are left out', () => {
    const f = buildPagedFilters({
      ...base,
      warehouseId: uuid(9),
      categoryIds: [uuid(1), uuid(2)],
      locationIds: [uuid(3)],
      charterIds: [uuid(4)],
    }).filters;
    expect(f.warehouse_ids).toEqual([uuid(9)]);
    expect(f.category_ids).toEqual([uuid(1), uuid(2)]);
    expect(f.location_ids).toEqual([uuid(3)]);
    expect(f.charter_ids).toEqual([uuid(4)]);
    expect(f).not.toHaveProperty('charter_generic');
    const none = buildPagedFilters(base).filters;
    for (const k of [
      'warehouse_ids',
      'category_ids',
      'location_ids',
      'charter_ids',
      'charter_generic',
    ]) {
      expect(none).not.toHaveProperty(k);
    }
  });

  it('the "no charter" choice is charter_generic, alone or beside real charters', () => {
    expect(buildPagedFilters({ ...base, charterIds: [GENERIC] }).filters).toMatchObject({
      charter_generic: true,
    });
    expect(buildPagedFilters({ ...base, charterIds: [GENERIC] }).filters).not.toHaveProperty(
      'charter_ids',
    );
    const both = buildPagedFilters({ ...base, charterIds: [GENERIC, uuid(4)] }).filters;
    expect(both).toMatchObject({ charter_generic: true, charter_ids: [uuid(4)] });
  });
});

describe('parsePagedAnswer: a shape that is not the documented one never crashes', () => {
  const good = {
    mode: 'units',
    ceiling: 10000,
    total: 2,
    next: null,
    rows: [{ id: uuid(1), unit: null }],
  };

  it('reads the documented answer', () => {
    expect(parsePagedAnswer(good)).toEqual({
      mode: 'units',
      ceiling: 10000,
      total: 2,
      next: null,
      rows: [{ id: uuid(1), unit: null }],
    });
  });

  it('an older answer with no mode or ceiling reads as unit mode', () => {
    const a = parsePagedAnswer({ total: 1, next: 'c', rows: [{ id: uuid(1) }] });
    expect(a).toMatchObject({ mode: 'units', total: 1, next: 'c' });
  });

  it('unknown extra fields are ignored', () => {
    expect(parsePagedAnswer({ ...good, extra: { a: 1 } })).not.toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['no rows', { total: 1, next: null }],
    ['rows not a list', { total: 1, next: null, rows: {} }],
    ['a row without an id', { total: 1, next: null, rows: [{}] }],
    ['an id that is not a uuid', { total: 1, next: null, rows: [{ id: 'abc' }] }],
    ['total not a number', { total: 'many', next: null, rows: [] }],
    ['total negative', { total: -1, next: null, rows: [] }],
    ['next a number', { total: 1, next: 5, rows: [] }],
    ['mode unknown', { mode: 'wide', total: 1, next: null, rows: [] }],
  ])('refuses %s', (_name, raw) => {
    expect(parsePagedAnswer(raw)).toBeNull();
  });
});

interface Seed {
  ids: string[];
  /** unit key by id (null: alone) */
  unit: Map<string, string | null>;
}

/** A fake database: rows in sort order with units that stay whole, paged by cursor like the function. */
function fakeServer(seed: Seed, opts: { mode?: 'units' | 'plain' } = {}) {
  const calls: Record<string, unknown>[] = [];
  const mode = opts.mode ?? 'units';
  // units in order of first member
  const units: string[][] = [];
  const seenUnit = new Map<string, string[]>();
  for (const id of seed.ids) {
    const u = seed.unit.get(id) ?? null;
    if (u === null || mode === 'plain') units.push([id]);
    else if (seenUnit.has(u)) seenUnit.get(u)!.push(id);
    else {
      const arr = [id];
      seenUnit.set(u, arr);
      units.push(arr);
    }
  }
  const client: PagedClient = {
    rpc(fn, args) {
      calls.push({ fn, ...args });
      const cur = args.p_cursor === null ? 0 : Number(String(args.p_cursor).replace('c', ''));
      const take = args.p_units as number;
      const slice = units.slice(cur, cur + take);
      const rows = slice.flatMap((u) =>
        u.map((id) => ({ id, unit: mode === 'plain' ? null : (seed.unit.get(id) ?? null) })),
      );
      const nextAt = cur + slice.length;
      return Promise.resolve({
        data: {
          mode,
          ceiling: 10000,
          total: seed.ids.length,
          next: nextAt < units.length ? `c${nextAt}` : null,
          rows,
        },
        error: null,
      });
    },
  };
  return { client, calls };
}

const readRowsFrom =
  (known: Set<string>) =>
  (ids: readonly string[]): Promise<{ id: string; name: string }[]> =>
    Promise.resolve(
      ids.filter((i) => known.has(i)).map((id) => ({ id, name: `Item ${id.slice(-4)}` })),
    );

function seedOf(n: number, familyEvery: number, familySize: number): Seed {
  const ids: string[] = [];
  const unit = new Map<string, string | null>();
  let k = 1;
  let fam = 0;
  while (ids.length < n) {
    if (familyEvery > 0 && ids.length % familyEvery === 0 && ids.length + familySize <= n) {
      fam += 1;
      for (let j = 0; j < familySize; j++) {
        const id = uuid(k++);
        ids.push(id);
        unit.set(id, `sku:FAM-${fam}`);
      }
    } else {
      const id = uuid(k++);
      ids.push(id);
      unit.set(id, null);
    }
  }
  return { ids, unit };
}

describe('readPagedPage: one page through the member own client', () => {
  it('asks for 50 units and the 300-row budget, with the organization, view, sort, cursor and filters', async () => {
    const seed = seedOf(120, 0, 1);
    const { client, calls } = fakeServer(seed);
    const filters = { status: 'active' };
    const page = await readPagedPage({
      client,
      organizationId: 'org-1',
      view: 'items',
      sort: 'name_asc',
      filters,
      cursor: null,
      readRows: readRowsFrom(new Set(seed.ids)),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      fn: 'inventory_list_page',
      p_organization_id: 'org-1',
      p_view: 'items',
      p_filters: filters,
      p_sort: 'name_asc',
      p_cursor: null,
      p_units: PAGED_PAGE_UNITS,
      p_rows: PAGED_PAGE_ROWS,
    });
    expect(PAGED_PAGE_UNITS).toBe(50);
    expect(page.answer.total).toBe(120);
    expect(page.rows).toHaveLength(50);
  });

  it('returns the rows in the order of the answer, not the order the database read them', async () => {
    const seed = seedOf(5, 0, 1);
    const { client } = fakeServer(seed);
    const page = await readPagedPage({
      client,
      organizationId: 'o',
      view: 'books',
      sort: 'updated_desc',
      filters: {},
      cursor: null,
      // a reader that answers in reverse
      readRows: (ids) => Promise.resolve([...ids].reverse().map((id) => ({ id }))),
    });
    expect(page.rows.map((r) => r.id)).toEqual(seed.ids);
  });

  it('a row that was deleted between the two reads is left out, the rest stay', async () => {
    const seed = seedOf(4, 0, 1);
    const { client } = fakeServer(seed);
    const page = await readPagedPage({
      client,
      organizationId: 'o',
      view: 'items',
      sort: 'updated_desc',
      filters: {},
      cursor: null,
      readRows: readRowsFrom(new Set([seed.ids[0]!, seed.ids[2]!])),
    });
    expect(page.rows.map((r) => r.id)).toEqual([seed.ids[0], seed.ids[2]]);
  });

  it('a missing function is "unavailable", by code or by words', async () => {
    for (const error of [
      { code: 'PGRST202', message: 'Could not find the function public.inventory_list_page' },
      { code: '42883', message: 'function public.inventory_list_page(uuid) does not exist' },
      {
        message:
          'Could not find the function public.inventory_list_page(p_cursor) in the schema cache',
      },
    ]) {
      const client: PagedClient = { rpc: () => Promise.resolve({ data: null, error }) };
      await expect(
        readPagedPage({
          client,
          organizationId: 'o',
          view: 'items',
          sort: 'name_asc',
          filters: {},
          cursor: null,
          readRows: () => Promise.resolve([]),
        }),
      ).rejects.toBeInstanceOf(PagedReadUnavailableError);
    }
  });

  it('Postgres 42883 and PostgREST PGRST202 alone, with any words, are "unavailable"', async () => {
    for (const code of ['42883', 'PGRST202']) {
      const client: PagedClient = {
        rpc: () => Promise.resolve({ data: null, error: { code, message: 'x' } }),
      };
      await expect(
        readPagedPage({
          client,
          organizationId: 'o',
          view: 'items',
          sort: 'name_asc',
          filters: {},
          cursor: null,
          readRows: () => Promise.resolve([]),
        }),
      ).rejects.toBeInstanceOf(PagedReadUnavailableError);
    }
  });

  it('a refused cursor (22023) is its own error, so the screen can say "start again"', async () => {
    const client: PagedClient = {
      rpc: () =>
        Promise.resolve({
          data: null,
          error: { code: '22023', message: 'the cursor does not belong to this request' },
        }),
    };
    await expect(
      readPagedPage({
        client,
        organizationId: 'o',
        view: 'items',
        sort: 'name_asc',
        filters: {},
        cursor: 'zzz',
        readRows: () => Promise.resolve([]),
      }),
    ).rejects.toBeInstanceOf(PagedCursorRefusedError);
  });

  it('any other error, a thrown request and a shape that is not documented are "failed", never a crash or an empty list', async () => {
    const cases: PagedClient[] = [
      {
        rpc: () =>
          Promise.resolve({
            data: null,
            error: { code: '57014', message: 'canceling statement due to statement timeout' },
          }),
      },
      { rpc: () => Promise.reject(new Error('Network request failed')) },
      { rpc: () => Promise.resolve({ data: { hello: 1 }, error: null }) },
      { rpc: () => Promise.resolve({ data: null, error: null }) },
    ];
    for (const client of cases) {
      await expect(
        readPagedPage({
          client,
          organizationId: 'o',
          view: 'items',
          sort: 'name_asc',
          filters: {},
          cursor: null,
          readRows: () => Promise.resolve([]),
        }),
      ).rejects.toBeInstanceOf(PagedReadFailedError);
    }
  });

  it('a failed read of the rows is "failed" too', async () => {
    const seed = seedOf(3, 0, 1);
    const { client } = fakeServer(seed);
    await expect(
      readPagedPage({
        client,
        organizationId: 'o',
        view: 'items',
        sort: 'name_asc',
        filters: {},
        cursor: null,
        readRows: () => Promise.reject(new Error('read failed')),
      }),
    ).rejects.toBeInstanceOf(PagedReadFailedError);
  });
});

describe('readItemRowsByIds: the rows of a page, as the member, in batches', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => fixtureUuid(i));

  it('reads the organization, filters ids in batches of at most 100 and orders by id', async () => {
    const client = fakePostgrest(
      rowsServer((call) =>
        (inValues(call, 'id') ?? []).map((id) => ({ id, name: `n-${String(id)}` })),
      ),
    );
    const rows = await readItemRowsByIds<{ id: string }>(client, 'org-1', 'id, name', ids(250));
    expect(rows).toHaveLength(250);
    expect(client.calls).toHaveLength(3);
    for (const c of client.calls) {
      expect(c.table).toBe('inventory_items');
      expect(filterValue(c, 'eq', 'organization_id')).toBe('org-1');
      expect(inValues(c, 'id')!.length).toBeLessThanOrEqual(IN_FILTER_MAX_VALUES);
      expect(c.order).toEqual([['id', true]]);
    }
  });

  it('a failed batch is thrown, never a short page', async () => {
    const client = fakePostgrest(() => ({
      data: null,
      error: { message: 'fetch failed' },
      status: 0,
    }));
    await expect(readItemRowsByIds(client, 'org-1', 'id', ids(5))).rejects.toBeInstanceOf(
      IdBatchReadError,
    );
  });

  it('no ids, no request', async () => {
    const client = fakePostgrest(rowsServer(() => []));
    expect(await readItemRowsByIds(client, 'org-1', 'id', [])).toEqual([]);
    expect(client.calls).toHaveLength(0);
  });
});

describe('readPagedFirstPage: never throws, so the first 1,000 rows stay on screen', () => {
  const args = (
    client: PagedClient,
    readRows: (ids: readonly string[]) => Promise<{ id: string }[]>,
  ) => ({
    client,
    organizationId: 'o',
    view: 'items' as const,
    sort: 'updated_desc' as const,
    filters: {},
    readRows,
  });

  it('a page', async () => {
    const seed = seedOf(10, 0, 1);
    const { client } = fakeServer(seed);
    const r = await readPagedFirstPage(args(client, readRowsFrom(new Set(seed.ids))));
    expect(r.kind).toBe('page');
  });

  it('a missing function is "unavailable"', async () => {
    const client: PagedClient = {
      rpc: () => Promise.resolve({ data: null, error: { code: 'PGRST202' } }),
    };
    expect((await readPagedFirstPage(args(client, () => Promise.resolve([])))).kind).toBe(
      'unavailable',
    );
  });

  it('any other trouble is "failed" with its text', async () => {
    const client: PagedClient = { rpc: () => Promise.reject(new Error('Network request failed')) };
    expect(await readPagedFirstPage(args(client, () => Promise.resolve([])))).toEqual({
      kind: 'failed',
      message: 'Network request failed',
    });
  });
});

describe('a walk to the end: every row once, groups whole, the order of the answer', () => {
  async function walkAll(seed: Seed, mode: 'units' | 'plain') {
    const { client } = fakeServer(seed, { mode });
    const readRows = readRowsFrom(new Set(seed.ids));
    let shown: { id: string; name: string }[] = [];
    let cursor: string | null = null;
    const pages: string[][] = [];
    for (let guard = 0; guard < 1000; guard++) {
      const page: PagedPage<{ id: string; name: string }> = await readPagedPage({
        client,
        organizationId: 'o',
        view: 'items',
        sort: 'name_asc',
        filters: {},
        cursor,
        readRows,
      });
      pages.push(page.rows.map((r) => r.id));
      shown = appendDroppingSeen(shown, page.rows);
      cursor = page.answer.next;
      if (cursor === null) break;
    }
    return { shown, pages };
  }

  it('2,500 items with families of 4: all reached, none twice, none skipped, order kept', async () => {
    const seed = seedOf(2500, 7, 4);
    const { shown, pages } = await walkAll(seed, 'units');
    expect(shown.map((r) => r.id)).toEqual(seed.ids);
    expect(new Set(shown.map((r) => r.id)).size).toBe(2500);
    expect(pages.length).toBeGreaterThan(1);
    // a family is never split between two pages
    const pageOf = new Map<string, number>();
    pages.forEach((p, i) => p.forEach((id) => pageOf.set(id, i)));
    const famPages = new Map<string, Set<number>>();
    for (const id of seed.ids) {
      const u = seed.unit.get(id);
      if (!u) continue;
      if (!famPages.has(u)) famPages.set(u, new Set());
      famPages.get(u)!.add(pageOf.get(id)!);
    }
    for (const [, set] of famPages) expect(set.size).toBe(1);
  });

  it('5,000 items alone, in plain mode: all reached once', async () => {
    const seed = seedOf(5000, 0, 1);
    const { shown } = await walkAll(seed, 'plain');
    expect(shown).toHaveLength(5000);
    expect(shown.map((r) => r.id)).toEqual(seed.ids);
  });

  it('a row the server answers again on a later page (an edit moved it across) is not shown twice', () => {
    const a = [{ id: 'a' }, { id: 'b' }];
    const next = appendDroppingSeen(a, [{ id: 'b' }, { id: 'c' }]);
    expect(next.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('the walk state: load more, a failed page, start again', () => {
  const answer = (over: Partial<PagedAnswer> = {}): PagedAnswer => ({
    mode: 'units',
    ceiling: 10000,
    total: 3100,
    next: 'c1',
    rows: [],
    ...over,
  });

  it('a first page with a next cursor offers load more; without one it is the end', () => {
    expect(walkFromFirstPage(answer())).toMatchObject({
      more: 'idle',
      next: 'c1',
      total: 3100,
      mode: 'units',
    });
    expect(walkFromFirstPage(answer({ next: null }))).toMatchObject({ more: 'idle', next: null });
  });

  it('load more starts once; a second press while loading, or at the end, starts nothing', () => {
    const w = walkFromFirstPage(answer());
    const started = walkMoreStarted(w);
    expect(started).not.toBeNull();
    expect(started!.walk.more).toBe('loading');
    expect(started!.cursor).toBe('c1');
    expect(walkMoreStarted(started!.walk)).toBeNull();
    expect(walkMoreStarted(walkFromFirstPage(answer({ next: null })))).toBeNull();
  });

  it('an arriving page moves the cursor and the total', () => {
    const started = walkMoreStarted(walkFromFirstPage(answer()))!;
    const w = walkMoreArrived(started.walk, answer({ next: 'c2', total: 3101 }));
    expect(w).toMatchObject({ more: 'idle', next: 'c2', total: 3101 });
  });

  it('a failed page keeps the cursor and says so, and the same press retries it', () => {
    const started = walkMoreStarted(walkFromFirstPage(answer()))!;
    const failed = walkMoreFailed(started.walk, new PagedReadFailedError('x'));
    expect(failed).toMatchObject({ more: 'failed', next: 'c1' });
    expect(walkMoreStarted(failed)!.cursor).toBe('c1');
  });

  it('a refused cursor asks to start again from the top, and does not retry the same cursor', () => {
    const started = walkMoreStarted(walkFromFirstPage(answer()))!;
    const again = walkMoreFailed(started.walk, new PagedReadUnavailableError());
    expect(again.more).toBe('failed');
    const refused = walkMoreFailed(started.walk, new PagedCursorRefusedError());
    expect(refused.more).toBe('again');
    expect(walkMoreStarted(refused)).toBeNull();
  });

  it('a page that answers in another mode than the walk began in asks to start again', () => {
    const started = walkMoreStarted(walkFromFirstPage(answer()))!;
    expect(walkMoreArrived(started.walk, answer({ mode: 'plain' })).more).toBe('again');
  });
});

describe('PagedWalkController: the presses of Load more, and a walk that ends', () => {
  const rowsOf = (...ids: string[]) => ids.map((id) => ({ id }));
  const page = (
    ids: string[],
    next: string | null,
    total = 10,
    mode: 'units' | 'plain' = 'units',
  ): PagedPage<{ id: string }> => ({
    answer: { mode, ceiling: 10000, total, next, rows: ids.map((id) => ({ id, unit: null })) },
    rows: rowsOf(...ids),
  });
  const setup = () => {
    const walks: (PagedWalk | null)[] = [];
    const added: string[][] = [];
    const c = new PagedWalkController<{ id: string }>({
      onWalk: (w) => walks.push(w),
      onRows: (r) => added.push(r.map((x) => x.id)),
    });
    return { c, walks, added };
  };
  const first = { mode: 'units' as const, total: 10, next: 'c1' };

  it('a press reads the page at the cursor, adds its rows, and moves the cursor', async () => {
    const { c, added } = setup();
    const cursors: string[] = [];
    c.begin(walkFromFirstPage(first), (cur) => {
      cursors.push(cur);
      return Promise.resolve(page(['a', 'b'], 'c2'));
    });
    await c.loadMore();
    expect(cursors).toEqual(['c1']);
    expect(added).toEqual([['a', 'b']]);
    expect(c.walk).toMatchObject({ more: 'idle', next: 'c2' });
  });

  it('a second press while a page loads reads nothing more', async () => {
    const { c } = setup();
    let reads = 0;
    let release: (p: PagedPage<{ id: string }>) => void = () => {};
    c.begin(walkFromFirstPage(first), () => {
      reads += 1;
      return new Promise((r) => (release = r));
    });
    const one = c.loadMore();
    const two = c.loadMore();
    release(page(['a'], null));
    await Promise.all([one, two]);
    expect(reads).toBe(1);
  });

  it('a page that arrives after the walk was cleared (a new sort, filter or search) is dropped', async () => {
    const { c, added } = setup();
    let release: (p: PagedPage<{ id: string }>) => void = () => {};
    c.begin(walkFromFirstPage(first), () => new Promise((r) => (release = r)));
    const press = c.loadMore();
    c.clear();
    release(page(['late'], 'c9'));
    await press;
    expect(added).toEqual([]);
    expect(c.walk).toBeNull();
  });

  it('a page that arrives after a NEW walk began (the list was read again) is dropped too', async () => {
    const { c, added } = setup();
    let release: (p: PagedPage<{ id: string }>) => void = () => {};
    c.begin(walkFromFirstPage(first), () => new Promise((r) => (release = r)));
    const press = c.loadMore();
    c.begin(walkFromFirstPage({ mode: 'units', total: 3, next: null }), () =>
      Promise.reject(new Error('unused')),
    );
    release(page(['late'], 'c9'));
    await press;
    expect(added).toEqual([]);
    expect(c.walk).toMatchObject({ total: 3, next: null, more: 'idle' });
  });

  it('a failed page keeps the rows and the cursor; the same press reads that page again', async () => {
    const { c, added } = setup();
    let attempt = 0;
    const cursors: string[] = [];
    c.begin(walkFromFirstPage(first), (cur) => {
      cursors.push(cur);
      attempt += 1;
      return attempt === 1
        ? Promise.reject(new PagedReadFailedError('x'))
        : Promise.resolve(page(['a'], null));
    });
    await c.loadMore();
    expect(c.walk).toMatchObject({ more: 'failed', next: 'c1' });
    expect(added).toEqual([]);
    await c.loadMore();
    expect(cursors).toEqual(['c1', 'c1']);
    expect(added).toEqual([['a']]);
    expect(c.walk).toMatchObject({ more: 'idle', next: null });
  });

  it('a page that answers in another mode than the walk began in is not added, and asks to start again', async () => {
    const { c, added } = setup();
    c.begin(walkFromFirstPage(first), () => Promise.resolve(page(['a'], 'c2', 10, 'plain')));
    await c.loadMore();
    expect(added).toEqual([]);
    expect(c.walk?.more).toBe('again');
  });

  it('a refused cursor asks to start again and a press then reads nothing', async () => {
    const { c } = setup();
    let reads = 0;
    c.begin(walkFromFirstPage(first), () => {
      reads += 1;
      return Promise.reject(new PagedCursorRefusedError());
    });
    await c.loadMore();
    expect(c.walk?.more).toBe('again');
    await c.loadMore();
    expect(reads).toBe(1);
  });

  it('at the end there is nothing to load', async () => {
    const { c } = setup();
    let reads = 0;
    c.begin(walkFromFirstPage({ mode: 'units', total: 5, next: null }), () => {
      reads += 1;
      return Promise.resolve(page([], null));
    });
    await c.loadMore();
    expect(reads).toBe(0);
  });

  it('walked to the end through a fake server, the rows added are the list, once each, in order', async () => {
    const seed = seedOf(1500, 11, 3);
    const { client } = fakeServer(seed);
    const readRows = readRowsFrom(new Set(seed.ids));
    const args = {
      client,
      organizationId: 'o',
      view: 'items' as const,
      sort: 'name_asc' as const,
      filters: {},
      readRows,
    };
    const firstPage = await readPagedPage({ ...args, cursor: null });
    let shown: { id: string; name: string }[] = [...firstPage.rows];
    const c = new PagedWalkController<{ id: string; name: string }>({
      onWalk: () => {},
      onRows: (rows) => {
        shown = appendDroppingSeen(shown, rows);
      },
    });
    c.begin(walkFromFirstPage(firstPage.answer), (cursor) => readPagedPage({ ...args, cursor }));
    for (let i = 0; i < 100 && c.walk?.next; i++) await c.loadMore();
    expect(c.walk?.next).toBeNull();
    expect(shown.map((r) => r.id)).toEqual(seed.ids);
  });
});

describe('walkShownState: a walk that ends short is never a silent dead end', () => {
  const walk = (over: Partial<PagedWalk> = {}): PagedWalk => ({
    mode: 'units',
    total: 1500,
    next: null,
    more: 'idle',
    ...over,
  });

  it('at the end with fewer rows shown than the total, the person is offered a restart', () => {
    expect(walkShownState(walk(), 725).more).toBe('again');
  });

  it('at the end with every row shown, nothing is offered', () => {
    expect(walkShownState(walk(), 1500).more).toBe('idle');
    expect(walkShownState(walk(), 1501).more).toBe('idle');
  });

  it('with a next page, short is normal: Load more stays', () => {
    expect(walkShownState(walk({ next: 'c9' }), 100).more).toBe('idle');
  });

  it('a page that is loading or failed keeps its own state (the cursor is still there anyway)', () => {
    expect(walkShownState(walk({ next: 'c9', more: 'loading' }), 100).more).toBe('loading');
    expect(walkShownState(walk({ next: 'c9', more: 'failed' }), 100).more).toBe('failed');
  });

  it('a restart is only ever a state the person presses: the walk itself never starts again', () => {
    const w = walk();
    expect(walkShownState(w, 10)).toEqual({ ...w, more: 'again' });
    expect(walkMoreStarted(walkShownState(w, 10))).toBeNull();
  });
});

describe('the words a person sees', () => {
  it('"Showing N of M", with thousands separators', () => {
    expect(pagedShowingLine(60, 3100)).toBe('Showing 60 of 3,100');
    expect(pagedShowingLine(5000, 5000)).toBe('Showing 5,000 of 5,000');
  });

  it('the sentences', () => {
    expect(PAGED_SENTENCES.loadMore).toBe('Load more');
    expect(PAGED_SENTENCES.retry).toBe('Try again');
    expect(PAGED_SENTENCES.failed).toBe('That did not load. Try again.');
    expect(PAGED_SENTENCES.changed).toBe(
      'This list changed while you were reading it. Start again from the top.',
    );
    expect(PAGED_SENTENCES.startAgain).toBe('Start again from the top');
    expect(PAGED_SENTENCES.plainNote).toBe(
      'This list is long, so it is shown in sort order. Groups are drawn only from the rows loaded so far, and a group may gain more rows as you load more.',
    );
    expect(PAGED_SENTENCES.firstPageFailed).toBe(
      'The rest of this list did not load. Pull down to try again.',
    );
    expect(PAGED_SENTENCES.searchCut).toBe(
      'Only the first 8 words of your search are used on a list this long.',
    );
  });
});
