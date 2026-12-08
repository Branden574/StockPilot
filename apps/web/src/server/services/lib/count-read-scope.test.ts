// readCountScope: which cycle counts a caller reads, resolved for a service
// context. A warehouse-access read that failed is answered as every other
// warehouse check answers it: a ForbiddenError marked accessUnreadable, with
// the sentence the pages show, so routes answer the retryable 503 and pages
// can say the access could not be checked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  getWarehouseAccess: vi.fn(),
}));

import { WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE } from '@/lib/auth/page-warehouse';
import { ForbiddenError, getWarehouseAccess } from '@/lib/auth/warehouse';

import { readCountScope } from './count-read-scope';

type Caller = Parameters<typeof makeServiceContext>[1];

function ctxFor(caller: Caller) {
  return makeServiceContext(makeSupabaseStub({}), caller);
}

function accessUnreadable(hasAllAccess = false) {
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    readableIds: [],
    writableIds: [],
    hasAllAccess,
    primaryWarehouseId: null,
    unreadable: true,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('readCountScope: a warehouse access read that failed', () => {
  it.each(['staff', 'viewer'] as const)(
    '%s: refused as "could not be checked", to try again',
    async (role) => {
      accessUnreadable();
      const error = await readCountScope(ctxFor({ role, userId: 'u-dana' })).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ForbiddenError);
      expect(error).toMatchObject({
        accessUnreadable: true,
        message: WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
      });
      expect(WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE).toBe(
        "We couldn't check your warehouse access. Try again in a moment.",
      );
    },
  );

  it('a manager is decided by role, with no warehouse read at all', async () => {
    accessUnreadable();
    await expect(readCountScope(ctxFor({ role: 'manager', userId: 'u-dana' }))).resolves.toEqual({
      kind: 'every',
    });
    expect(getWarehouseAccess).not.toHaveBeenCalled();
  });
});

describe('readCountScope: a warehouse access read that answered', () => {
  it('a member limited to warehouses reads those, and counts assigned to them', async () => {
    vi.mocked(getWarehouseAccess).mockResolvedValue({
      readableIds: ['wh-a'],
      writableIds: ['wh-a'],
      hasAllAccess: false,
      primaryWarehouseId: 'wh-a',
    });
    const scope = await readCountScope(ctxFor({ role: 'staff', userId: 'u-dana' }));
    expect(scope).toMatchObject({ kind: 'warehouses', warehouseIds: ['wh-a'] });
  });

  it('a member with no readable warehouse reads none, without an error', async () => {
    vi.mocked(getWarehouseAccess).mockResolvedValue({
      readableIds: [],
      writableIds: [],
      hasAllAccess: false,
      primaryWarehouseId: null,
    });
    await expect(
      readCountScope(ctxFor({ role: 'staff', userId: 'u-dana' })),
    ).resolves.toMatchObject({ kind: 'none' });
  });
});
