import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ItemImagesService.signedUrls starts one per-path cache read (the master
 * signer's unstable_cache entry) for every photo path it is given. One large
 * workspace used to start over a thousand at once, and on a server whose limit
 * is 1,024 open files each read held one. The reads now share one bound for
 * the whole server process: this file holds that bound, and that nothing else
 * about the answer moved (order, failure count, memo, batch overlap).
 */

const { reads, createSignedUrlMock, createSignedUrlsMock, reportError } = vi.hoisted(() => ({
  reads: {
    inFlight: 0,
    peak: 0,
    events: [] as string[],
    perPath: new Map<string, number>(),
    throwFor: (_path: string): boolean => false,
    delayFor: (_path: string): number => 0,
  },
  createSignedUrlMock: vi.fn(),
  createSignedUrlsMock: vi.fn(),
  reportError: vi.fn(async (_err: unknown, _context: unknown) => {}),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

// A stand-in for the data cache that counts the reads in flight. Only the
// master signer is instrumented; its callback (a miss) still runs for real.
vi.mock('next/cache', () => ({
  unstable_cache: vi.fn((fn: (...a: never[]) => Promise<unknown>, keyParts?: string[]) => {
    if (keyParts?.[0] !== 'item-image-master-signed-v5') return fn;
    return async (path: string) => {
      reads.inFlight += 1;
      reads.peak = Math.max(reads.peak, reads.inFlight);
      reads.events.push('read-start');
      reads.perPath.set(path, (reads.perPath.get(path) ?? 0) + 1);
      try {
        await new Promise((r) => setTimeout(r, reads.delayFor(path)));
        if (reads.throwFor(path)) throw new Error('cache read failed');
        return await (fn as unknown as (p: string) => Promise<unknown>)(path);
      } finally {
        reads.inFlight -= 1;
        reads.events.push('read-end');
      }
    };
  }),
}));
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

import type { ServiceContext } from './context';
import { ItemImagesService } from './item-images';
import {
  PHOTO_ADDRESS_READS_IN_FLIGHT as N,
  photoAddressReadSlotState,
} from './lib/photo-address-read-gate';

const ORG = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
// A distinct prefix per test keeps the module's in-process signing memo from
// answering one test with another's URL.
const pathOf = (p: string, i: number) =>
  `${ORG}/${p.repeat(8)}-0000-4000-8000-${String(i).padStart(12, '0')}/primary.webp`;
const pathsOf = (p: string, n: number) => Array.from({ length: n }, (_, i) => pathOf(p, i));
const svc = () => new ItemImagesService({} as unknown as ServiceContext);

beforeEach(() => {
  reportError.mockClear();
  reads.inFlight = 0;
  reads.peak = 0;
  reads.events = [];
  reads.perPath = new Map();
  reads.throwFor = () => false;
  // Uneven answer times, so a result list built in the order reads FINISH
  // would not match the order the paths were asked in.
  reads.delayFor = (path) => (path.charCodeAt(path.length - '/primary.webp'.length - 1) % 3) * 2;
  createSignedUrlMock.mockReset();
  createSignedUrlsMock.mockReset();
  createSignedUrlMock.mockImplementation(async (path: string) => ({
    data: { signedUrl: `https://signed-single/${path}` },
    error: null,
  }));
  createSignedUrlsMock.mockImplementation(async (paths: string[]) => {
    reads.events.push('batch');
    return {
      data: paths.map((path) => ({ path, signedUrl: `https://signed/${path}`, error: null })),
      error: null,
    };
  });
});

describe('signedUrls bounds its per-path cache reads', () => {
  it(`never has more than ${N} reads in flight for one call of 5,000 paths, and answers every path in the order asked`, async () => {
    const paths = pathsOf('a', 5000);
    const map = await svc().signedUrls(paths);
    expect(reads.peak).toBe(N);
    expect(map.size).toBe(5000);
    expect([...map.keys()]).toEqual(paths);
    for (const path of [paths[0]!, paths[2499]!, paths[4999]!]) {
      expect(map.get(path)).toBe(`https://signed/${path}`);
    }
    expect(reads.inFlight).toBe(0);
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
    expect(createSignedUrlMock).not.toHaveBeenCalled();
  });

  it(`holds the same bound across three calls that overlap`, async () => {
    const [a, b, c] = [pathsOf('b', 2000), pathsOf('c', 2000), pathsOf('d', 2000)];
    const [ma, mb, mc] = await Promise.all([
      svc().signedUrls(a),
      svc().signedUrls(b),
      svc().signedUrls(c),
    ]);
    expect(reads.peak).toBe(N);
    expect([...ma.keys()]).toEqual(a);
    expect([...mb.keys()]).toEqual(b);
    expect([...mc.keys()]).toEqual(c);
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
  });

  it('starts the batched signing before the first cache read begins, and the reads overlap it', async () => {
    const paths = pathsOf('e', 2500);
    await svc().signedUrls(paths);
    // 2,500 paths are three calls of at most 1,000, all started in one go.
    expect(reads.events.slice(0, 3)).toEqual(['batch', 'batch', 'batch']);
    expect(reads.events[3]).toBe('read-start');
    // The reads consumed the batch: no single signing call was needed.
    expect(createSignedUrlMock).not.toHaveBeenCalled();
    expect(createSignedUrlsMock).toHaveBeenCalledTimes(3);
  });

  it('a read that fails gives its place back, is counted once, is not remembered, and the rest finish', async () => {
    const paths = pathsOf('f', 600);
    const bad = new Set(paths.filter((_, i) => i % 7 === 0));
    reads.throwFor = (p) => bad.has(p);
    const map = await svc().signedUrls(paths);
    expect(map.size).toBe(600 - bad.size);
    for (const p of bad) expect(map.has(p)).toBe(false);
    expect(reads.peak).toBeLessThanOrEqual(N);
    expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });
    // One report for the call, with the failed count.
    expect(reportError).toHaveBeenCalledTimes(1);
    const extra = (
      reportError.mock.calls[0]?.[1] as { extra: { requested: number; failed: number } }
    ).extra;
    expect(extra.requested).toBe(600);
    expect(extra.failed).toBe(bad.size);

    // Nothing null was remembered: a second call reads exactly the failed paths again.
    reads.perPath = new Map();
    reads.throwFor = () => false;
    reportError.mockClear();
    const again = await svc().signedUrls(paths);
    expect(again.size).toBe(600);
    expect([...reads.perPath.keys()].sort()).toEqual([...bad].sort());
    expect(reportError).not.toHaveBeenCalled();
  });

  it('remembers what it answered: a second call for the same paths reads nothing', async () => {
    const paths = pathsOf('0', 300);
    await svc().signedUrls(paths);
    const before = reads.events.length;
    const again = await svc().signedUrls(paths);
    expect(again.size).toBe(300);
    expect(reads.events.length).toBe(before);
  });

  it('a small call is not made to wait for a large one that started first', async () => {
    reads.delayFor = () => 3;
    const finished: string[] = [];
    const big = svc()
      .signedUrls(pathsOf('1', 4000))
      .then(() => finished.push('big'));
    const small = svc()
      .signedUrls(pathsOf('2', 50))
      .then(() => finished.push('small'));
    await Promise.all([big, small]);
    expect(finished).toEqual(['small', 'big']);
  });

  it('a path that cannot be signed never takes a place or starts a read', async () => {
    const map = await svc().signedUrls(['not/a/valid/path', '../../etc/passwd']);
    expect(map.size).toBe(0);
    expect(reads.events.filter((e) => e === 'read-start')).toHaveLength(0);
  });
});
