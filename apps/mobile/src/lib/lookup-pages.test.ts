import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { PageResult } from './id-batches';
import { readAllLookupPages } from './lookup-pages';
import { POSTGREST_MAX_ROWS } from './inventory-paging';

/** A table of `total` made-up rows, served the way the server serves it: at
 *  most POSTGREST_MAX_ROWS per answer. */
function table(total: number) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `row-${i}` }));
  const asked: [number, number][] = [];
  const page = (from: number, to: number): PageResult<{ id: string }> => {
    asked.push([from, to]);
    const end = Math.min(to, from + POSTGREST_MAX_ROWS - 1);
    return { data: all.slice(from, end + 1), error: null };
  };
  return { all, asked, page };
}

describe('readAllLookupPages', () => {
  it('reads past the 1,000-row cap and returns every row in order', async () => {
    const t = table(2300);
    const res = await readAllLookupPages<{ id: string }>((from, to) =>
      Promise.resolve(t.page(from, to)),
    );
    expect(res.error).toBeNull();
    expect(res.data).toHaveLength(2300);
    expect(res.data).toEqual(t.all);
    expect(t.asked).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it('a short first page is the whole list: one request', async () => {
    const t = table(40);
    const res = await readAllLookupPages<{ id: string }>((from, to) =>
      Promise.resolve(t.page(from, to)),
    );
    expect(res.data).toHaveLength(40);
    expect(t.asked).toHaveLength(1);
  });

  it('a later page that fails gives no rows and the message, never the first page as the list', async () => {
    const t = table(2300);
    const res = await readAllLookupPages<{ id: string }>((from, to) =>
      from >= 1000
        ? Promise.resolve({ data: null, error: { message: 'gateway timeout' }, status: 504 })
        : Promise.resolve(t.page(from, to)),
    );
    expect(res.data).toBeNull();
    expect(res.error).toEqual({ message: 'gateway timeout' });
  });

  it('a failed first page gives no rows and the message', async () => {
    const res = await readAllLookupPages<{ id: string }>(() =>
      Promise.resolve({ data: null, error: { message: 'permission denied' } }),
    );
    expect(res.data).toBeNull();
    expect(res.error?.message).toBe('permission denied');
  });

  it('a rejected request gives no rows and a message', async () => {
    const res = await readAllLookupPages<{ id: string }>(() =>
      Promise.reject(new Error('Network request failed')),
    );
    expect(res.data).toBeNull();
    expect(res.error?.message).toBe('Network request failed');
  });

  it('an empty body from a gateway still says what came back', async () => {
    const res = await readAllLookupPages<{ id: string }>(() =>
      Promise.resolve({
        data: null,
        error: { message: '' },
        status: 502,
        statusText: 'Bad Gateway',
      }),
    );
    expect(res.data).toBeNull();
    expect(res.error?.message).toBe('HTTP 502 Bad Gateway');
  });
});

const MOBILE_ROOT = path.resolve(__dirname, '../..');
const read = (file: string) =>
  readFileSync(path.join(MOBILE_ROOT, file), 'utf8').replace(/\s+/g, '');

describe('the five lookup reads page past 1,000 rows', () => {
  const ITEMS = 'app/(drawer)/(tabs)/inventory.tsx';
  const BOOKS = 'app/(drawer)/(tabs)/books.tsx';
  const TAGS = 'src/screens/tags.tsx';

  it.each([ITEMS, BOOKS, TAGS])('%s reads through readAllLookupPages', (file) => {
    const src = read(file);
    expect(src).toContain("import{readAllLookupPages}from'@/lib/lookup-pages';");
    expect(src).toContain('readAllLookupPages<');
  });

  it.each([
    [
      ITEMS,
      "supabase.from('categories').select('id, name').eq('organization_id', orgIdParam).is('deleted_at', null).order('name', { ascending: true }).order('id', { ascending: true }).range(from, to)",
    ],
    [
      ITEMS,
      "supabase.from('charters').select('id, name, code').eq('organization_id', orgIdParam).order('name', { ascending: true }).order('id', { ascending: true }).range(from, to)",
    ],
    [
      BOOKS,
      "supabase.from('categories').select('id, name').eq('organization_id', orgId).is('deleted_at', null).ilike('name', '%book%').order('name', { ascending: true }).order('id', { ascending: true }).range(from, to)",
    ],
    [
      BOOKS,
      "supabase.from('charters').select('id, name, code').eq('organization_id', orgId).order('name', { ascending: true }).order('id', { ascending: true }).range(from, to)",
    ],
    [
      TAGS,
      "supabase.from('tags').select('id, name, color').eq('organization_id', orgId).order('name', { ascending: true }).order('id', { ascending: true }).range(from, to)",
    ],
  ])('%s keeps the organization on screen and a stable order ending on id', (file, query) => {
    expect(read(file)).toContain(query.replace(/\s+/g, ''));
  });

  it('the Items and Books lists no longer read these two lookups in one unpaged request', () => {
    for (const file of [ITEMS, BOOKS]) {
      const src = read(file);
      expect(src).not.toMatch(
        /supabase\.from\('categories'\)\.select\('id,name'\)\.eq\('organization_id',orgId(Param)?\)\.is\('deleted_at',null\)(\.ilike\('name','%book%'\))?\.order\('name',\{ascending:true\}\),/,
      );
      expect(src).not.toMatch(
        /supabase\.from\('charters'\)\.select\('id,name,code'\)\.eq\('organization_id',orgId(Param)?\)\.order\('name',\{ascending:true\}\),/,
      );
    }
  });
});
