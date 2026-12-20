import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  appendDroppingSeen,
  distinctItemCount,
  isKeysetSort,
  isMissingFunctionError,
  KEYSET_CURSOR_MAX_CHARS,
  KEYSET_PAGE_ROWS,
  KEYSET_PAGE_UNITS,
  KEYSET_SORTS,
  KEYSET_UNIT_CEILING,
  makePagedReadInfo,
  parseKeysetAnswer,
  showingText,
} from './keyset-read';
import { INSTANT_MODE_MAX_ROWS } from './instant-mode';

// The paged read past the web cap (F11-6 step b): the names the web shares with migration 0631, pinned to the
// migration's own text, and the pure helpers the pages, the route and the table use.

const MIGRATION = readFileSync(
  fileURLToPath(
    new URL('../../../../../supabase/migrations/0631_inventory_list_page_keeps_groups_whole.sql', import.meta.url),
  ),
  'utf8',
);
const ID = '11111111-1111-4111-8111-111111111111';

describe('the numbers the web shares with migration 0631', () => {
  it('the ceiling is the migration v_ceiling (read from the migration text)', () => {
    const m = /v_ceiling constant integer := (\d+);/.exec(MIGRATION);
    expect(m).not.toBeNull();
    expect(KEYSET_UNIT_CEILING).toBe(Number(m![1]));
  });

  it('the sorts offered are exactly the migration sort list', () => {
    const m = /p_sort not in \(([^)]*)\)/.exec(MIGRATION);
    expect(m).not.toBeNull();
    const inMigration = [...m![1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!).sort();
    expect([...KEYSET_SORTS].sort()).toEqual(inMigration);
  });

  it('created_* and cost_* sorts are not offered (a view past the cap in one keeps its fixed slices)', () => {
    for (const s of ['created_desc', 'created_asc', 'cost_desc', 'cost_asc', '', 'name', undefined, null, 5]) {
      expect(isKeysetSort(s)).toBe(false);
    }
    for (const s of KEYSET_SORTS) expect(isKeysetSort(s)).toBe(true);
  });

  it('the web page size is 30 rows inside the function row budget; the cap is the instant-mode cap', () => {
    expect(KEYSET_PAGE_UNITS).toBe(30);
    expect(KEYSET_PAGE_ROWS).toBe(300);
    expect(INSTANT_MODE_MAX_ROWS).toBe(2000);
    expect(KEYSET_UNIT_CEILING).toBeGreaterThan(INSTANT_MODE_MAX_ROWS);
  });
});

describe('parseKeysetAnswer', () => {
  const good = { mode: 'units', ceiling: 10000, total: 2, next: 'abc', rows: [{ id: ID, unit: 'sku:A' }, { id: ID.replace(/1/g, '2'), unit: null }] };

  it('accepts the documented shape', () => {
    expect(parseKeysetAnswer(good)).toEqual(good);
    expect(parseKeysetAnswer({ ...good, mode: 'plain', next: null })?.mode).toBe('plain');
  });

  it.each([
    ['null', null],
    ['no mode', { ...good, mode: undefined }],
    ['a mode that is not one', { ...good, mode: 'both' }],
    ['a fractional ceiling', { ...good, ceiling: 1.5 }],
    ['a negative total', { ...good, total: -1 }],
    ['a next that is a number', { ...good, next: 5 }],
    ['a next past the cursor bound', { ...good, next: 'x'.repeat(KEYSET_CURSOR_MAX_CHARS + 1) }],
    ['rows that are not a list', { ...good, rows: {} }],
    ['a row id that is not a uuid', { ...good, rows: [{ id: 'nope', unit: null }] }],
    ['a unit that is a number', { ...good, rows: [{ id: ID, unit: 3 }] }],
  ])('refuses %s', (_name, input) => {
    expect(parseKeysetAnswer(input)).toBeNull();
  });
});

describe('appendDroppingSeen', () => {
  it('drops an arriving item the table already shows, keeps order, keeps every rack line of a new item', () => {
    const shown = [{ id: 'a', rack: 1 }, { id: 'b', rack: 1 }];
    const arriving = [{ id: 'b', rack: 2 }, { id: 'c', rack: 1 }, { id: 'c', rack: 2 }];
    expect(appendDroppingSeen(shown, arriving)).toEqual([
      { id: 'a', rack: 1 },
      { id: 'b', rack: 1 },
      { id: 'c', rack: 1 },
      { id: 'c', rack: 2 },
    ]);
  });

  it('counts items, not rack lines', () => {
    expect(distinctItemCount([{ id: 'a' }, { id: 'a' }, { id: 'b' }])).toBe(2);
  });
});

describe('the function being absent', () => {
  it('is recognised by PostgREST PGRST202, Postgres 42883 and the message', () => {
    expect(isMissingFunctionError({ code: 'PGRST202', message: 'x' })).toBe(true);
    expect(isMissingFunctionError({ code: '42883', message: 'x' })).toBe(true);
    expect(isMissingFunctionError({ code: '', message: 'Could not find the function public.inventory_list_page(...)' })).toBe(true);
  });
  it('does not mistake a refused cursor or another failure for it', () => {
    expect(isMissingFunctionError({ code: '22023', message: 'cursor' })).toBe(false);
    expect(isMissingFunctionError({ code: '57014', message: 'timeout' })).toBe(false);
    expect(isMissingFunctionError(null)).toBe(false);
  });
});

describe('makePagedReadInfo and the footer words', () => {
  const base = {
    view: 'items' as const,
    sort: 'updated_desc' as const,
    answer: { mode: 'units' as const, ceiling: 10000, total: 2500, next: 'c' },
    filters: { q: 'jacket', status: 'active' as const },
    warehouseId: null,
  };
  it('a different sort, search, filter or warehouse is a different list (the table starts again)', () => {
    const k = makePagedReadInfo(base).viewKey;
    expect(makePagedReadInfo({ ...base, sort: 'name_asc' }).viewKey).not.toBe(k);
    expect(makePagedReadInfo({ ...base, filters: { ...base.filters, q: 'coat' } }).viewKey).not.toBe(k);
    expect(makePagedReadInfo({ ...base, filters: { ...base.filters, stock: 'low' } }).viewKey).not.toBe(k);
    expect(makePagedReadInfo({ ...base, warehouseId: 'w1' }).viewKey).not.toBe(k);
    expect(makePagedReadInfo({ ...base, view: 'books' }).viewKey).not.toBe(k);
    expect(makePagedReadInfo(base).viewKey).toBe(k);
  });
  it('says "Showing N of M" and nothing about units', () => {
    expect(showingText(60, 2500)).toBe('Showing 60 of 2,500');
  });
});
