import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * F11 photo writes: a book cover that is kept (rehostCover inserts the item's
 * main photo row) expires the organization's order photo maps and no other's.
 * The assistant's bulk book import runs inside the chat route's streamed body,
 * where a tag recorded after the handler returned is never sent (the guard in
 * inventory-list-invalidation.guard.test.ts), so the service records it through
 * the streamed-writes helper: queued while the stream runs, recorded once from
 * after() when the stream's writes are flushed. Outside a stream it is recorded
 * at once. A cover that is not kept expires nothing. Made-up ids, one tiny picture.
 */

const { revalidateTag, afterCallbacks } = vi.hoisted(() => ({
  revalidateTag: vi.fn(),
  afterCallbacks: [] as Array<() => Promise<void> | void>,
}));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (fn: () => Promise<void> | void) => {
    afterCallbacks.push(fn);
  },
}));
vi.mock('next/cache', () => ({ revalidateTag, revalidatePath: vi.fn(), unstable_cache: (fn: unknown) => fn }));

// Deterministic network. safeFetch dispatches through undici; every hop it
// takes shows up here, so `undiciFetch.mock.calls` IS the record of what this
// process actually connected to.
const undiciFetch = vi.fn();
vi.mock('undici', () => ({
  Agent: class {
    async close() {
      /* no-op */
    }
  },
  fetch: (...args: unknown[]) => undiciFetch(...args),
}));

// The cover hosts are real hostnames; resolve them to a public address so the
// guard's private-range check is the only thing that can reject them.
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
}));

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    userId: 'user-test',
    organizationId: 'org-test',
    role: 'admin',
  })),
}));

// The known-malware scan (stage 6e-2) has its own tests (server/security/
// upload-scan.test.ts); here only that a stored cover is handed to it.
vi.mock('@/server/security/upload-scan', () => ({ scanStoredUploadLater: vi.fn() }));


import { runStreamedStockWrites } from './lib/inventory-list-cache';
import { BooksImportService } from './books-import';

const ITEM_ID = 'item-1';
const COVER_URL = 'https://books.google.com/books/content?id=made-up&printsec=frontcover';
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

function okImage() {
  const headers = new Map<string, string>([['content-type', 'image/png']]);
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(TINY_PNG);
        c.close();
      },
    }),
  };
}

function backfillStub(insertError: { message: string; code?: string } | null = null) {
  const s = makeSupabaseStub({
    'inventory_items.select': {
      data: [{ id: ITEM_ID, custom_fields: { thumbnail_url: COVER_URL } }],
      error: null,
    },
    'item_images.select': { data: [], error: null },
    'item_images.insert': { data: null, error: insertError },
  });
  const bucket = {
    upload: vi.fn(async () => ({ data: { path: 'p' }, error: null })),
    remove: vi.fn(async () => ({ data: [], error: null })),
    createSignedUrl: vi.fn(),
  };
  s.client.storage.from = vi.fn(() => bucket) as never;
  return s;
}

beforeEach(() => {
  afterCallbacks.length = 0;
  vi.clearAllMocks();
  undiciFetch.mockReset();
});

const photoMapTags = () =>
  revalidateTag.mock.calls.filter(([tag]) => String(tag).startsWith('orders-photo-map:'));
const svcFor = (client: ReturnType<typeof backfillStub>['client']) =>
  new BooksImportService(makeServiceContext(client, { organizationId: 'org-test' }));

describe('a kept book cover expires the organization\u2019s order photo maps', () => {
  it('inside a streamed body (the assistant\u2019s import): nothing is recorded while the stream runs, then exactly this organization once, when the writes are flushed', async () => {
    undiciFetch.mockResolvedValueOnce(okImage());
    const svc = svcFor(backfillStub().client);
    const res = await runStreamedStockWrites('test.stream', () => svc.backfillCovers());
    expect(res).toMatchObject({ rehosted: 1, failed: 0 });
    expect(photoMapTags()).toEqual([]);
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]!();
    expect(photoMapTags()).toEqual([['orders-photo-map:org-test', { expire: 0 }]]);
  });

  it('outside a stream: recorded at once', async () => {
    undiciFetch.mockResolvedValueOnce(okImage());
    expect(await svcFor(backfillStub().client).backfillCovers()).toMatchObject({ rehosted: 1 });
    expect(photoMapTags()).toEqual([['orders-photo-map:org-test', { expire: 0 }]]);
  });

  it('a cover whose row could not be written expires nothing, in or out of a stream', async () => {
    undiciFetch.mockResolvedValue(okImage());
    const svc = svcFor(backfillStub({ message: 'down' }).client);
    await runStreamedStockWrites('test.stream', () => svc.backfillCovers());
    for (const cb of afterCallbacks) await cb();
    expect(photoMapTags()).toEqual([]);
  });
});
