import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * F11 photo writes: Backfill covers writes each rehosted cover as the book's
 * main photo row, so it expires the organization's order photo maps (and no
 * other organization's); a run that rehosted nothing expires nothing. Made-up
 * ids; the import service is a double (its own tests cover the rehost).
 */

const h = vi.hoisted(() => ({
  result: { rehosted: 0, alreadyHadPrimary: 0, noUrlOnRow: 0, failed: 0, scanned: 0 },
  revalidateTag: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: h.revalidateTag }));
vi.mock('@/server/loaders/inventory-list', () => ({
  revalidateInventoryListForCurrentOrg: vi.fn(async () => true),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: vi.fn(async () => ({ organizationId: 'org-made-up', userId: 'user-made-up' })),
}));
vi.mock('@/server/services/books-import', () => ({
  BooksImportService: class {
    async backfillCovers() {
      return h.result;
    }
  },
}));

import { backfillBookCoversAction } from './books-backfill-covers';

beforeEach(() => vi.clearAllMocks());

const photoMapTags = () =>
  h.revalidateTag.mock.calls.filter(([tag]) => String(tag).startsWith('orders-photo-map:'));

describe('backfillBookCoversAction and the order photo maps', () => {
  it('a run that rehosted covers expires this organization\u2019s maps, now', async () => {
    h.result = { rehosted: 3, alreadyHadPrimary: 0, noUrlOnRow: 0, failed: 1, scanned: 4 };
    expect((await backfillBookCoversAction()).ok).toBe(true);
    expect(photoMapTags()).toEqual([['orders-photo-map:org-made-up', { expire: 0 }]]);
  });

  it('a run that rehosted nothing expires nothing', async () => {
    h.result = { rehosted: 0, alreadyHadPrimary: 2, noUrlOnRow: 0, failed: 0, scanned: 2 };
    expect((await backfillBookCoversAction()).ok).toBe(true);
    expect(photoMapTags()).toEqual([]);
  });
});
