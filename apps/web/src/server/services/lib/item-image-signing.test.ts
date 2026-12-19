import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Signing item photos without the shared data cache, for pages under a
 * link's own address (the return request page): this instance's memo first,
 * then ONE batched createSignedUrls, and never a call through the cached
 * per-path signer. The member pages keep that signer. Made-up ids and paths.
 */

const { cachedCalls, createSignedUrlMock, createSignedUrlsMock, reportError } = vi.hoisted(() => ({
  /** The key of every cached (unstable_cache) function called, in order. */
  cachedCalls: [] as string[],
  createSignedUrlMock: vi.fn(),
  createSignedUrlsMock: vi.fn(),
  reportError: vi.fn(async (_err: unknown, _context: unknown) => {}),
}));
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>, keyParts: string[]) =>
    async (...args: unknown[]) => {
      cachedCalls.push(keyParts[0]!);
      return fn(...args);
    },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    storage: {
      from: () => ({
        createSignedUrl: createSignedUrlMock,
        createSignedUrls: createSignedUrlsMock,
      }),
    },
  }),
}));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import type { ServiceContext } from '../context';
import { ItemImagesService } from '../item-images';

import { primaryImagesWithThumbsWithoutDataCache } from './item-image-signing';

const ORG = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
// A distinct prefix per test keeps the module's memo from answering one test
// with another's URL.
const itemId = (p: string, i: number) =>
  `${p.repeat(8)}-0000-4000-8000-${String(i).padStart(12, '0')}`;
const master = (id: string) => `${ORG}/${id}/primary.webp`;
const thumb = (id: string) => `${ORG}/${id}/t.webp`;

function ctxWithPhotos(ids: string[]) {
  const stub = makeSupabaseStub({
    'item_images.select': {
      data: ids.map((id) => ({
        item_id: id,
        storage_path: master(id),
        thumb_path: thumb(id),
        lqip: 'data:blur',
        is_primary: true,
        sort_order: 0,
      })),
      error: null,
    },
  });
  return makeServiceContext(stub.client, { organizationId: ORG }) as unknown as ServiceContext;
}

beforeEach(() => {
  cachedCalls.length = 0;
  reportError.mockClear();
  createSignedUrlMock.mockReset();
  createSignedUrlsMock.mockReset();
  createSignedUrlMock.mockImplementation(async (path: string) => ({
    data: { signedUrl: `https://signed.test/single/${path}` },
    error: null,
  }));
  createSignedUrlsMock.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({
      path,
      signedUrl: `https://signed.test/batch/${path}`,
      error: null,
    })),
    error: null,
  }));
});

describe('primaryImagesWithThumbsWithoutDataCache', () => {
  it('signs master and thumbnail in one batched call and never calls the cached signer', async () => {
    const ids = [itemId('a', 1), itemId('a', 2)];
    const out = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);

    expect(cachedCalls).toEqual([]);
    expect(createSignedUrlMock).not.toHaveBeenCalled();
    expect(createSignedUrlsMock).toHaveBeenCalledTimes(1);
    expect([...(createSignedUrlsMock.mock.calls[0]![0] as string[])].sort()).toEqual(
      [master(ids[0]!), thumb(ids[0]!), master(ids[1]!), thumb(ids[1]!)].sort(),
    );
    expect(out.get(ids[0]!)).toEqual({
      url: `https://signed.test/batch/${master(ids[0]!)}`,
      thumbUrl: `https://signed.test/batch/${thumb(ids[0]!)}`,
      lqip: 'data:blur',
    });
  });

  it('answers what the member pages answer for the same photos (same read, same shape)', async () => {
    const ids = [itemId('b', 1)];
    const linkPage = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);
    const memberPage = await new ItemImagesService(
      ctxWithPhotos(ids),
    ).primaryImagesWithThumbsForItems(ids);
    expect([...linkPage.keys()]).toEqual([...memberPage.keys()]);
    expect(Object.keys(linkPage.get(ids[0]!)!)).toEqual(Object.keys(memberPage.get(ids[0]!)!));
    // The member page went through the cached per-path signer.
    expect(cachedCalls.length).toBeGreaterThan(0);
  });

  it("uses a URL the member pages already put in this instance's memo, with no storage call", async () => {
    const ids = [itemId('c', 1)];
    await new ItemImagesService(ctxWithPhotos(ids)).primaryImagesWithThumbsForItems(ids);
    createSignedUrlsMock.mockClear();
    cachedCalls.length = 0;

    const out = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);
    expect(createSignedUrlsMock).not.toHaveBeenCalled();
    expect(cachedCalls).toEqual([]);
    expect(out.get(ids[0]!)?.url).toBe(`https://signed.test/batch/${master(ids[0]!)}`);
  });

  it('does not write its own URLs to the member memo: the member pages still read theirs from the cached signer', async () => {
    const ids = [itemId('d', 1)];
    await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);
    cachedCalls.length = 0;
    await new ItemImagesService(ctxWithPhotos(ids)).primaryImagesWithThumbsForItems(ids);
    // Re-pinned by chore/cached-signed-addresses-state-their-keys: the master signer states its own key.
    expect(cachedCalls).toContain('item-image-master-signed-v5');
  });

  it('a path the batch could not sign has no photo, reported once with a count, and is not signed one by one', async () => {
    const ids = [itemId('e', 1), itemId('e', 2)];
    createSignedUrlsMock.mockImplementation(async (paths: string[]) => ({
      data: paths.map((path) =>
        path === master(ids[1]!)
          ? { path, signedUrl: null, error: 'Object not found' }
          : { path, signedUrl: `https://signed.test/batch/${path}`, error: null },
      ),
      error: null,
    }));
    const out = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);
    expect(out.has(ids[0]!)).toBe(true);
    expect(out.has(ids[1]!)).toBe(false);
    expect(createSignedUrlMock).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]![1]).toMatchObject({
      tag: 'item_images.sign_failed',
      extra: { method: 'signedUrlsWithoutDataCache', failed: 1 },
    });
  });

  it('no items: no read and no storage call', async () => {
    const out = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos([]), []);
    expect(out.size).toBe(0);
    expect(createSignedUrlsMock).not.toHaveBeenCalled();
  });
});

describe("the return request page's URLs on one instance", () => {
  it('a second sign of the same photos on this instance reuses its URLs, with no storage call', async () => {
    const ids = [itemId('f', 1)];
    const first = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);
    createSignedUrlsMock.mockClear();
    createSignedUrlsMock.mockImplementation(async (paths: string[]) => ({
      data: paths.map((path) => ({
        path,
        signedUrl: `https://signed.test/later/${path}`,
        error: null,
      })),
      error: null,
    }));
    const second = await primaryImagesWithThumbsWithoutDataCache(ctxWithPhotos(ids), ids);
    expect(createSignedUrlsMock).not.toHaveBeenCalled();
    expect(second.get(ids[0]!)).toEqual(first.get(ids[0]!));
  });
});
