import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { audit } from './audit';
import { CategoriesService } from './categories';
import { LocationsService } from './locations';
import { SuppliersService } from './suppliers';

/**
 * B158 (c): an edit whose id matches no row of the active organization (a
 * supplier, location or category removed in another tab, or an id from
 * another organization) answers not_found with the plain sentence, never the
 * generic internal error that `.single()` gave when the update matched no
 * row. Nothing is recorded.
 */

const ID = '00000000-0000-4000-8000-0000000000c1';
const NO_ROW = { data: null, error: null };

const svcCtx = (client: unknown) => makeServiceContext(client) as never;

beforeEach(() => vi.clearAllMocks());

describe('an edit of an id that matches no row', () => {
  it('a supplier answers "Supplier not found."', async () => {
    const stub = makeSupabaseStub({ 'suppliers.select': NO_ROW, 'suppliers.update': NO_ROW });
    await expect(
      new SuppliersService(svcCtx(stub.client)).update(ID, { name: 'Harbor Paper Co' }),
    ).rejects.toMatchObject({ code: 'not_found', message: 'Supplier not found.' });
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('a location answers "Location not found."', async () => {
    const stub = makeSupabaseStub({ 'locations.select': NO_ROW, 'locations.update': NO_ROW });
    await expect(
      new LocationsService(svcCtx(stub.client)).update(ID, { notes: 'Back room' }),
    ).rejects.toMatchObject({ code: 'not_found', message: 'Location not found.' });
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('a category answers "Category not found."', async () => {
    const stub = makeSupabaseStub({ 'categories.select': NO_ROW, 'categories.update': NO_ROW });
    await expect(
      new CategoriesService(svcCtx(stub.client)).update(ID, { name: 'Field gear' }),
    ).rejects.toMatchObject({ code: 'not_found', message: 'Category not found.' });
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('a failed write is still the internal error', async () => {
    const stub = makeSupabaseStub({
      'suppliers.select': NO_ROW,
      'suppliers.update': { data: null, error: { message: 'connection reset', code: '08006' } },
    });
    await expect(
      new SuppliersService(svcCtx(stub.client)).update(ID, { name: 'Harbor Paper Co' }),
    ).rejects.toMatchObject({ code: 'internal_error' });
  });
});
