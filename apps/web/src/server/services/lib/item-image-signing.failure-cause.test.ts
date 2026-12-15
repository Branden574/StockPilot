import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A failed signing says its cause in the server log, and nothing else
 * changes: the same answer, the same calls. The log text is built from short
 * names only (fetch-failure-cause.ts), never a message, an address or a
 * token. Made-up ids, paths and tokens only.
 */

const { createSignedUrlMock, createSignedUrlsMock, reportError } = vi.hoisted(() => ({
  createSignedUrlMock: vi.fn(),
  createSignedUrlsMock: vi.fn(),
  reportError: vi.fn(async (_err: unknown, _context: unknown) => {}),
}));
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>) =>
    async (...args: unknown[]) =>
      fn(...args),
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

import {
  batchSignPaths,
  newSignTally,
  runWithSignTally,
  signedUrlsWithoutDataCache,
} from './item-image-signing';

const ORG = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const SECRET = 'SECRET-TOKEN-123';
const ADDRESS = `https://files.example.test/storage/v1/object/sign/item-images/x.webp?token=${SECRET}`;
const id = (p: string, i: number) => `${p.repeat(8)}-0000-4000-8000-${String(i).padStart(12, '0')}`;
const path = (p: string, i: number) => `${ORG}/${id(p, i)}/primary.webp`;

/** What supabase-js hands back for a failed fetch: a storage error that
 *  carries the thrown error as originalError. */
function storageUnknownError(code: string, syscall: string) {
  const thrown = new TypeError(`fetch failed ${ADDRESS}`);
  (thrown as { cause?: unknown }).cause = Object.assign(new Error(`lookup ${ADDRESS}`), {
    code,
    syscall,
  });
  // supabase-js words the wrapper from the thrown error's own message, which
  // for a failed fetch is just "fetch failed"; the address sits only deeper.
  return Object.assign(new Error('fetch failed'), {
    name: 'StorageUnknownError',
    originalError: thrown,
  });
}

let warn: { mock: { calls: unknown[][] } };
const lines = () => warn.mock.calls.map((c) => c.map(String).join(' '));
const batchLines = () => lines().filter((l) => l.includes('batch sign failed'));

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  reportError.mockClear();
  createSignedUrlMock.mockReset();
  createSignedUrlsMock.mockReset();
  createSignedUrlMock.mockImplementation(async (p: string) => ({
    data: { signedUrl: `https://signed.test/single/${p}` },
    error: null,
  }));
});

describe('the batch signing call', () => {
  it('a failed call logs one line: asked, answered and the cause names, and no path or address', async () => {
    const paths = [path('a', 1), path('a', 2)];
    createSignedUrlsMock.mockResolvedValue({
      data: null,
      error: storageUnknownError('EBUSY', 'getaddrinfo'),
    });
    const out = await batchSignPaths(paths);
    expect(out.size).toBe(0);
    const found = batchLines();
    expect(found).toHaveLength(1);
    expect(found[0]).toBe(
      '[item-image] batch sign failed: asked=2 answered=0 ' +
        'name=TypeError cause.code=EBUSY cause.name=Error cause.syscall=getaddrinfo',
    );
    for (const leak of [SECRET, 'files.example.test', ORG, 'primary.webp']) {
      expect(found[0]).not.toContain(leak);
    }
  });

  it('a call that rejects logs one line the same way', async () => {
    createSignedUrlsMock.mockRejectedValue(new DOMException('slow', 'TimeoutError'));
    await batchSignPaths([path('b', 1)]);
    expect(batchLines()).toEqual([
      '[item-image] batch sign failed: asked=1 answered=0 ' +
        'name=TimeoutError cause.code=- cause.name=- cause.syscall=-',
    ]);
  });

  it('only the failed call of two logs a line, with its own count', async () => {
    const paths = Array.from({ length: 1001 }, (_, i) => path('c', i));
    createSignedUrlsMock.mockImplementation(async (chunk: string[]) =>
      chunk.length === 1000
        ? {
            data: chunk.map((p) => ({ path: p, signedUrl: `https://signed.test/b/${p}`, error: null })),
            error: null,
          }
        : { data: null, error: storageUnknownError('ECONNRESET', 'read') },
    );
    const out = await batchSignPaths(paths);
    expect(out.size).toBe(1000);
    expect(batchLines()).toHaveLength(1);
    expect(batchLines()[0]).toContain('asked=1 answered=0');
  });

  it('a call that answers logs no line', async () => {
    createSignedUrlsMock.mockImplementation(async (chunk: string[]) => ({
      data: chunk.map((p) => ({ path: p, signedUrl: `https://signed.test/b/${p}`, error: null })),
      error: null,
    }));
    await batchSignPaths([path('d', 1)]);
    expect(batchLines()).toEqual([]);
  });

  it('the answer and the calls are the same with and without a cause on the failure', async () => {
    const paths = [path('e', 1), path('e', 2), path('e', 3)];
    async function run(error: unknown) {
      createSignedUrlsMock.mockReset();
      createSignedUrlsMock.mockResolvedValue({ data: null, error });
      const out = await batchSignPaths(paths);
      return { out: [...out.entries()], calls: createSignedUrlsMock.mock.calls };
    }
    const withCause = await run(storageUnknownError('EBUSY', 'getaddrinfo'));
    const without = await run({ message: 'plain' });
    expect(withCause).toEqual(without);
    const rejects = async (err: unknown) => {
      createSignedUrlsMock.mockReset();
      createSignedUrlsMock.mockRejectedValue(err);
      const out = await batchSignPaths(paths);
      return { out: [...out.entries()], calls: createSignedUrlsMock.mock.calls };
    };
    expect(await rejects(storageUnknownError('EBUSY', 'x'))).toEqual(await rejects('boom'));
  });

  it('the same failure through the link-page signer still reports once and gives no URL', async () => {
    createSignedUrlsMock.mockResolvedValue({ data: null, error: storageUnknownError('EBUSY', 'x') });
    const out = await signedUrlsWithoutDataCache([path('f', 1)]);
    expect(out.size).toBe(0);
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe('the single signing failure line', () => {
  function service() {
    const stub = makeSupabaseStub({});
    return new ItemImagesService(
      makeServiceContext(stub.client, { organizationId: ORG }) as unknown as ServiceContext,
    );
  }

  it('carries the cause names after the existing text', async () => {
    const p = path('1', 1);
    createSignedUrlsMock.mockResolvedValue({ data: null, error: { message: 'plain' } });
    createSignedUrlMock.mockResolvedValue({
      data: null,
      error: storageUnknownError('EBUSY', 'getaddrinfo'),
    });
    const out = await service().signedUrls([p]);
    expect(out.size).toBe(0);
    const single = lines().filter((l) => l.includes('master sign failed'));
    expect(single).toHaveLength(1);
    expect(single[0]).toContain(`[item-image] master sign failed (${p}): sign master failed: `);
    expect(single[0]).toContain(
      '(name=TypeError cause.code=EBUSY cause.name=Error cause.syscall=getaddrinfo)',
    );
    expect(single[0]).not.toContain(SECRET);
    expect(single[0]).not.toContain('files.example.test');
  });

  it('the answer, the calls and the report are the same with and without a cause', async () => {
    async function run(p: string, error: unknown) {
      createSignedUrlsMock.mockReset();
      createSignedUrlMock.mockReset();
      reportError.mockClear();
      createSignedUrlsMock.mockResolvedValue({ data: null, error: { message: 'plain' } });
      createSignedUrlMock.mockResolvedValue({ data: null, error });
      const out = await service().signedUrls([p]);
      const ctx = reportError.mock.calls[0]![1] as { tag: string; level: string; extra: Record<string, unknown> };
      return {
        out: [...out.entries()],
        batchArgs: createSignedUrlsMock.mock.calls.map((c) => c[0]),
        singleArgs: createSignedUrlMock.mock.calls.map((c) => c[0]),
        report: { tag: ctx.tag, level: ctx.level, method: ctx.extra.method, failed: ctx.extra.failed },
      };
    }
    const a = await run(path('2', 1), storageUnknownError('EBUSY', 'getaddrinfo'));
    const b = await run(path('2', 1).replace('/primary', '/p2'), { message: 'fetch failed' });
    // Same shape; only the path text differs between the two runs.
    expect(a.out).toEqual([]);
    expect(b.out).toEqual([]);
    expect(a.batchArgs.length).toBe(b.batchArgs.length);
    expect(a.singleArgs.length).toBe(b.singleArgs.length);
    expect(a.report).toEqual(b.report);
  });
});

describe('the signing tally', () => {
  function service() {
    const stub = makeSupabaseStub({});
    return new ItemImagesService(
      makeServiceContext(stub.client, { organizationId: ORG }) as unknown as ServiceContext,
    );
  }

  it('counts asked, signed by the batch, signed singly and failed within one run', async () => {
    const [p1, p2, p3, p4] = [path('3', 1), path('3', 2), path('3', 3), path('3', 4)] as [
      string,
      string,
      string,
      string,
    ];
    createSignedUrlsMock.mockImplementation(async (chunk: string[]) => ({
      data: chunk
        .filter((p) => p === p1 || p === p2)
        .map((p) => ({ path: p, signedUrl: `https://signed.test/b/${p}`, error: null })),
      error: null,
    }));
    createSignedUrlMock.mockImplementation(async (p: string) =>
      p === p4
        ? { data: null, error: storageUnknownError('EBUSY', 'x') }
        : { data: { signedUrl: `https://signed.test/s/${p}` }, error: null },
    );
    const tally = newSignTally();
    await runWithSignTally(tally, () => service().signedUrls([p1, p2, p3, p4, 'not-a-path']));
    expect(tally).toEqual({ calls: 1, asked: 4, signedByBatch: 2, signedSingly: 1, failed: 1 });
  });

  it('a second call for the same paths adds to asked only (answered from this instance)', async () => {
    const p = path('4', 1);
    createSignedUrlsMock.mockImplementation(async (chunk: string[]) => ({
      data: chunk.map((x) => ({ path: x, signedUrl: `https://signed.test/b/${x}`, error: null })),
      error: null,
    }));
    const tally = newSignTally();
    await runWithSignTally(tally, async () => {
      await service().signedUrls([p]);
      await service().signedUrls([p]);
    });
    expect(tally).toEqual({ calls: 2, asked: 2, signedByBatch: 1, signedSingly: 0, failed: 0 });
  });

  it('outside a run nothing is counted and nothing throws', async () => {
    createSignedUrlsMock.mockImplementation(async (chunk: string[]) => ({
      data: chunk.map((x) => ({ path: x, signedUrl: `https://signed.test/b/${x}`, error: null })),
      error: null,
    }));
    const out = await service().signedUrls([path('5', 1)]);
    expect(out.size).toBe(1);
  });
});
