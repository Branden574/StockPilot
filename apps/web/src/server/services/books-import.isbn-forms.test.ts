import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The assistant's bulk ISBN import (BooksImportService, the AI tool's
 * preview and execute) is the second books import, beside Books > Bulk ISBN
 * import (InventoryService.bulkCreate). It compared ISBN strings exactly, so a
 * book stocked under its ISBN-13 came in again when the list gave its ISBN-10,
 * and a list that carried both forms of one book created it twice (B26). It
 * now matches a book by either form, as the dashboard import does.
 */

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/lib/books/lookup', async () => {
  const actual = await vi.importActual<typeof import('@/lib/books/lookup')>('@/lib/books/lookup');
  return {
    ...actual,
    lookupIsbn: vi.fn(async (isbn: string) => ({
      isbn,
      title: `Book ${isbn}`,
      authors: [],
      publisher: null,
      publishedDate: null,
      description: null,
      pageCount: null,
      thumbnailUrl: null,
      grade: null,
      source: 'google-books' as const,
    })),
  };
});

import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { BOOK_IN_RECOVERY_SKIPPED, BooksImportService } from './books-import';

// One book, both forms of its ISBN (a checksum-valid pair), and another book.
const ISBN10 = '0306406152';
const ISBN13 = '9780306406157';
const OTHER13 = '9780140449136';

type Stored = {
  id: string;
  organization_id: string;
  name: string;
  barcode: string;
  quantity_on_hand: number;
  deleted_at: string | null;
};

function harness(stored: Stored[], opts: { pairReadFails?: boolean } = {}) {
  const stub = makeSupabaseStub({
    'inventory_items.select': servedLikePostgrest(stored),
    'organizations.select': { data: { plan: 'enterprise' }, error: null },
    'warehouse_charters.select': opts.pairReadFails
      ? { data: null, error: { message: 'upstream timeout' } }
      : { data: { charter_id: 'charter-north' }, error: null },
    'inventory_items.insert': { data: [], error: null },
  });
  const svc = new BooksImportService(
    makeServiceContext(stub.client, { organizationId: 'org-1' }) as never,
  );
  const inserts = () =>
    [...stub.chainsAll.entries()].flatMap(([table, chains]) =>
      chains.filter((c) => c.includes('insert')).map(() => table),
    );
  return { svc, inserts };
}

const book = (barcode: string, over: Partial<Stored> = {}): Stored => ({
  id: `stored-${barcode}`,
  organization_id: 'org-1',
  name: `Stocked ${barcode}`,
  barcode,
  quantity_on_hand: 3,
  deleted_at: null,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("the assistant's bulk ISBN import matches a book by either form of its ISBN", () => {
  it('an ISBN-10 is already there when the book is stocked under its ISBN-13', async () => {
    const { svc } = harness([book(ISBN13)]);
    const { rows } = await svc.preview([ISBN10]);
    expect(rows[0]).toMatchObject({
      status: 'duplicate_in_db',
      existing: { id: `stored-${ISBN13}` },
    });
  });

  it('an ISBN-13 is already there when the book is stocked under its ISBN-10', async () => {
    const { svc } = harness([book(ISBN10)]);
    const { rows } = await svc.preview([ISBN13]);
    expect(rows[0]).toMatchObject({ status: 'duplicate_in_db' });
  });

  it("never matches another organization's book", async () => {
    const { svc } = harness([book(ISBN13, { organization_id: 'org-2' })]);
    const { rows } = await svc.preview([ISBN13]);
    expect(rows[0]).toMatchObject({ status: 'ready' });
  });

  it('a list that carries both forms of one book takes the first and calls the second a repeat', async () => {
    const { svc } = harness([]);
    const { rows } = await svc.preview([ISBN10, OTHER13, ISBN13]);
    expect(rows.map((r) => r.status)).toEqual(['ready', 'ready', 'duplicate_in_list']);
  });
});

/**
 * B52: a book whose record sits in Recovery was invisible to the duplicate
 * read (it asked for live records only), so the import made a second record
 * of it and said nothing. It is skipped now, as the dashboard import skips
 * it, and its row says where the book is.
 */
describe("the assistant's bulk ISBN import skips a book that is in Recovery", () => {
  const IN_RECOVERY =
    'Skipped: this book is in Recovery. Restore it from Settings > Recovery, then import again.';
  const deleted = { deleted_at: '2026-10-01T00:00:00Z' };

  it('the constant is the approved sentence', () => {
    expect(BOOK_IN_RECOVERY_SKIPPED).toBe(IN_RECOVERY);
  });

  it('the preview marks the row as already there and says it is in Recovery', async () => {
    const { svc } = harness([book(ISBN13, deleted)]);
    const { rows, totals } = await svc.preview([ISBN13, OTHER13]);
    expect(rows[0]).toMatchObject({
      status: 'duplicate_in_db',
      existing: { id: `stored-${ISBN13}`, inRecovery: true },
      error: IN_RECOVERY,
    });
    expect(rows[1]).toMatchObject({ status: 'ready', error: null });
    expect(totals).toMatchObject({ ready: 1, duplicateInDb: 1 });
  });

  it('finds the Recovery record from the other form of its ISBN', async () => {
    const { svc } = harness([book(ISBN13, deleted)]);
    const { rows } = await svc.preview([ISBN10]);
    expect(rows[0]).toMatchObject({ status: 'duplicate_in_db', error: IN_RECOVERY });
  });

  it('a live record of the same book wins: a plain duplicate, with no Recovery line', async () => {
    for (const stored of [
      [book(ISBN13, { id: 'gone', ...deleted }), book(ISBN13, { id: 'live' })],
      [book(ISBN13, { id: 'live' }), book(ISBN13, { id: 'gone', ...deleted })],
      [book(ISBN10, { id: 'gone', ...deleted }), book(ISBN13, { id: 'live' })],
    ]) {
      const { svc } = harness(stored);
      const { rows } = await svc.preview([ISBN10]);
      expect(rows[0]).toMatchObject({
        status: 'duplicate_in_db',
        existing: { id: 'live', inRecovery: false },
        error: null,
      });
    }
  });

  it('the import writes nothing for it and lists it with the line', async () => {
    const { svc, inserts } = harness([book(ISBN13, deleted)]);
    const result = await svc.execute([ISBN10], { warehouseId: 'wh-a' });
    expect(result).toEqual({
      created: 0,
      skipped: 1,
      failed: [],
      skippedInRecovery: [{ isbn: ISBN10, reason: IN_RECOVERY }],
    });
    expect(inserts()).toEqual([]);
  });

  it('a plain duplicate is skipped without the line', async () => {
    const { svc } = harness([book(ISBN13)]);
    const result = await svc.execute([ISBN13], { warehouseId: 'wh-a' });
    expect(result).toEqual({ created: 0, skipped: 1, failed: [], skippedInRecovery: [] });
  });
});

describe("the assistant's bulk ISBN import: the warehouse and charter pairing", () => {
  it('refuses honestly, with nothing written, when the pairing cannot be read', async () => {
    const { svc, inserts } = harness([], { pairReadFails: true });
    const err = (await svc
      .execute([OTHER13], { warehouseId: 'wh-a', charterId: 'charter-north' })
      .catch((e: unknown) => e)) as { code: string; message: string };

    expect(err.code).toBe('internal_error');
    expect(err.message).not.toMatch(/not serviced/i);
    expect(inserts()).toEqual([]);
  });
});
