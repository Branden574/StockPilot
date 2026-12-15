import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * F11 photo writes: a book cover that is kept (rehostCover inserts the item's
 * main photo row) expires the organization's order photo maps and no other's;
 * a cover that is not kept (refused, not fetched, row not written) expires
 * nothing. Both entry points: Backfill covers and the import's own covers use
 * the same rehost. Made-up ids and one tiny picture.
 */

const { revalidateTag } = vi.hoisted(() => ({ revalidateTag: vi.fn() }));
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
  vi.clearAllMocks();
  undiciFetch.mockReset();
});

describe('STATED EXCEPTION: the book service records no photo map tag itself', () => {
  // BooksImportService.execute is run by the assistant's bulk import tool inside the chat route's streamed
  // body, where a tag recorded after the handler returned is never sent (next 16.4.5
  // route-modules/app-route/module.js resolvePendingRevalidations runs once, when the handler returns its
  // Response; guard: inventory-list-invalidation.guard.test.ts "nothing a streamed body can reach records a
  // cache tag outside the helper"). So the service must not call the expiry; its callers outside a stream do
  // (the Backfill covers action: books-backfill-covers.photo-map-expiry.test.ts). A cover attached by the
  // assistant's import stays out of the order photo maps until their entries age out (4 hours at most).
  it('a kept cover (Backfill covers path of the service) records no orders-photo-map tag', async () => {
    undiciFetch.mockResolvedValueOnce(okImage());
    const svc = new BooksImportService(makeServiceContext(backfillStub().client, { organizationId: 'org-test' }));
    expect(await svc.backfillCovers()).toMatchObject({ rehosted: 1, failed: 0 });
    expect(revalidateTag.mock.calls.filter(([tag]) => String(tag).startsWith('orders-photo-map:'))).toEqual([]);
  });
});
