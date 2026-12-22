import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Photo addresses, the export-size photo address, order attachment addresses
 * and procedure video addresses are all single-address reads from the data
 * cache. They share ONE bound for the whole server process
 * (lib/photo-address-read-gate.ts): at most 64 reads in flight at once, however
 * many of them are asked for and by which kind of caller. This file holds that
 * bound, and that nothing else about an answer moved (failures answer what
 * they answered, a failed read gives its place back, a warm read still reads
 * the cache and never reaches storage).
 */

const KEYS = vi.hoisted(
  () =>
    new Set([
      'item-image-master-signed-v5',
      'item-image-transform-signed-v4',
      'order-attachment-full-signed-v2',
      'order-attachment-thumb-signed-v3',
      'procedure-video-signed-v2',
    ]),
);

const { reads, createSignedUrl, createSignedUrls, reportError, fetchRows } = vi.hoisted(() => ({
  reads: {
    inFlight: 0,
    peak: 0,
    started: 0,
    store: new Map<string, string>(),
    throwFor: (_path: string): boolean => false,
  },
  createSignedUrl: vi.fn(),
  createSignedUrls: vi.fn(),
  reportError: vi.fn(async (_err: unknown, _context: unknown) => {}),
  fetchRows: { rows: [] as Array<{ item_id: string; storage_path: string; thumb_path: null }> },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

// A stand-in for the data cache that counts the reads in flight across every
// signer, keeps what a miss answered (so a second read is a hit), and does not
// store a throw. Each callback (a miss) still runs for real.
vi.mock('next/cache', () => ({
  unstable_cache: vi.fn((fn: (...a: never[]) => Promise<string>, keyParts?: string[]) => {
    const key = keyParts?.[0] ?? '';
    if (!KEYS.has(key)) return fn;
    return async (...args: unknown[]) => {
      reads.inFlight += 1;
      reads.peak = Math.max(reads.peak, reads.inFlight);
      reads.started += 1;
      try {
        await new Promise((r) => setTimeout(r, 1));
        const id = `${key}|${args.join('|')}`;
        const hit = reads.store.get(id);
        if (hit) return hit;
        if (reads.throwFor(String(args[0]))) throw new Error('cache read failed');
        const value = await (fn as unknown as (...a: unknown[]) => Promise<string>)(...args);
        reads.store.set(id, value);
        return value;
      } finally {
        reads.inFlight -= 1;
      }
    };
  }),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl, createSignedUrls }) } }),
}));
vi.mock('./lib/fetch-by-ids', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/fetch-by-ids')>()),
  fetchAllRowsByIds: vi.fn(async () => fetchRows.rows),
}));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import type { ServiceContext } from './context';
import { ItemImagesService } from './item-images';
import {
  PHOTO_ADDRESS_READS_IN_FLIGHT as N,
  photoAddressReadSlotState,
} from './lib/photo-address-read-gate';
import { OrderAttachmentsService } from './order-attachments';
import { ProcedureVideosService } from './procedure-videos';

const ORG = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const COUNT = 200;
const pad = (i: number) => String(i).padStart(12, '0');
const uuidOf = (p: string, i: number) => `${p.repeat(8)}-0000-4000-8000-${pad(i)}`;
const photoPath = (p: string, i: number) => `${ORG}/${uuidOf(p, i)}/primary.webp`;
const attachmentPath = (p: string, i: number) => `${ORG}/order-1/${uuidOf(p, i)}.jpg`;
const videoPath = (p: string, i: number) => `${ORG}/proc-1/${uuidOf(p, i)}.mp4`;

const itemsCtx = { organizationId: ORG, supabase: {} } as unknown as ServiceContext;
const exportPhotos = (p: string, n: number, bad: (path: string) => boolean = () => false) => {
  fetchRows.rows = Array.from({ length: n }, (_, i) => ({
    item_id: `${p}-${i}`,
    storage_path: photoPath(p, i),
    thumb_path: null,
  }));
  reads.throwFor = bad;
  return new ItemImagesService(itemsCtx).primaryImagesForServerDecoding(
    fetchRows.rows.map((r) => r.item_id),
  );
};
const attachmentRows = (p: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `att-${p}-${i}`,
    order_request_id: 'order-1',
    storage_path: attachmentPath(p, i),
    content_type: 'image/jpeg',
    kind: 'dropoff_photo',
    created_at: '2026-09-23T00:00:00Z',
  }));
const attachments = (p: string, n: number) => {
  const stub = makeSupabaseStub({
    'order_request_attachments.select': { data: attachmentRows(p, n), error: null },
  });
  return new OrderAttachmentsService(
    makeServiceContext(stub.client, { organizationId: ORG }) as unknown as ServiceContext,
  ).list('order-1');
};
const videos = (p: string, n: number) =>
  new ProcedureVideosService({ organizationId: ORG } as unknown as ServiceContext).signedUrls(
    Array.from({ length: n }, (_, i) => ({ procedureId: 'proc-1', path: videoPath(p, i) })),
  );
const plainPhotos = (p: string, n: number) =>
  new ItemImagesService(itemsCtx).signedUrls(Array.from({ length: n }, (_, i) => photoPath(p, i)));

const idle = () => expect(photoAddressReadSlotState()).toEqual({ inFlight: 0, waiting: 0 });

beforeEach(() => {
  reportError.mockClear();
  reads.inFlight = 0;
  reads.peak = 0;
  reads.started = 0;
  reads.store = new Map();
  reads.throwFor = () => false;
  fetchRows.rows = [];
  createSignedUrl.mockReset();
  createSignedUrls.mockReset();
  createSignedUrl.mockImplementation(async (path: string) => ({
    data: { signedUrl: `https://signed/${path}` },
    error: null,
  }));
  createSignedUrls.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({ path, signedUrl: `https://signed/${path}`, error: null })),
    error: null,
  }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('each kind of address read keeps to the shared bound', () => {
  it(`export-size photo addresses: ${COUNT} at once, never more than ${N} in flight, every one answered`, async () => {
    const map = await exportPhotos('a', COUNT);
    expect(reads.peak).toBe(N);
    expect(map.size).toBe(COUNT);
    expect(map.get('a-7')).toBe(`https://signed/${photoPath('a', 7)}`);
    idle();
  });

  it(`order attachment addresses: ${COUNT} rows (two reads each), never more than ${N} in flight, every one answered`, async () => {
    const list = await attachments('b', COUNT);
    expect(reads.started).toBe(COUNT * 2);
    expect(reads.peak).toBe(N);
    expect(list).toHaveLength(COUNT);
    expect(list.every((a) => a.url === `https://signed/${a.storagePath}`)).toBe(true);
    expect(list.every((a) => a.thumbUrl === `https://signed/${a.storagePath}`)).toBe(true);
    idle();
  });

  it(`procedure video addresses: ${COUNT} at once, never more than ${N} in flight, every one answered`, async () => {
    const map = await videos('c', COUNT);
    expect(reads.peak).toBe(N);
    expect(map.size).toBe(COUNT);
    expect(map.get(videoPath('c', 9))).toBe(`https://signed/${videoPath('c', 9)}`);
    idle();
  });
});

describe('all kinds share one bound of 64', () => {
  it('photo, export-size, attachment and video reads started together never pass 64 in flight in total', async () => {
    const [photos, exp, list, vids] = await Promise.all([
      plainPhotos('d', COUNT),
      exportPhotos('e', COUNT),
      attachments('f', COUNT),
      videos('1', COUNT),
    ]);
    expect(reads.started).toBe(COUNT * 5);
    expect(reads.peak).toBe(N);
    expect(photos.size).toBe(COUNT);
    expect(exp.size).toBe(COUNT);
    expect(list).toHaveLength(COUNT);
    expect(list.every((a) => a.url !== null && a.thumbUrl !== null)).toBe(true);
    expect(vids.size).toBe(COUNT);
    idle();
  });
});

describe('a failed read answers what it answered before and gives its place back', () => {
  it('export-size: the failed paths are left out, the rest answer, one report with the count', async () => {
    const bad = new Set(
      Array.from({ length: COUNT }, (_, i) => photoPath('2', i)).filter((_, i) => i % 5 === 0),
    );
    const map = await exportPhotos('2', COUNT, (p) => bad.has(p));
    expect(map.size).toBe(COUNT - bad.size);
    expect(reads.peak).toBeLessThanOrEqual(N);
    idle();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect((reportError.mock.calls[0]?.[1] as { extra: { failed: number } }).extra.failed).toBe(
      bad.size,
    );
  });

  it('attachments: a failed address is a null link and the rest answer', async () => {
    const fullBad = (i: number) => i % 4 === 0;
    const rows = attachmentRows('3', COUNT);
    const bad = new Set(rows.filter((_, i) => fullBad(i)).map((r) => r.storage_path));
    // Both signers throw for a bad path (full and thumb share the path), so
    // such a row has no link at all, exactly as without the bound.
    reads.throwFor = (p) => bad.has(p);
    const stub = makeSupabaseStub({
      'order_request_attachments.select': { data: rows, error: null },
    });
    const list = await new OrderAttachmentsService(
      makeServiceContext(stub.client, { organizationId: ORG }) as unknown as ServiceContext,
    ).list('order-1');
    expect(list).toHaveLength(COUNT);
    for (const a of list) {
      if (bad.has(a.storagePath)) {
        expect(a.url).toBeNull();
        expect(a.thumbUrl).toBeNull();
      } else {
        expect(a.url).toBe(`https://signed/${a.storagePath}`);
      }
    }
    expect(reads.peak).toBeLessThanOrEqual(N);
    idle();
  });

  it('videos: failed paths are left out, one report with the count, the rest answer', async () => {
    const bad = new Set(
      Array.from({ length: COUNT }, (_, i) => videoPath('4', i)).filter((_, i) => i % 6 === 0),
    );
    reads.throwFor = (p) => bad.has(p);
    const map = await videos('4', COUNT);
    expect(map.size).toBe(COUNT - bad.size);
    for (const p of bad) expect(map.has(p)).toBe(false);
    expect(reads.peak).toBeLessThanOrEqual(N);
    idle();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect((reportError.mock.calls[0]?.[1] as { extra: { failed: number } }).extra).toMatchObject({
      requested: COUNT,
      failed: bad.size,
    });
  });
});

describe('a warm read still reads the cache and never reaches storage', () => {
  it('a second ask for the same addresses signs nothing and stays inside the bound', async () => {
    await Promise.all([exportPhotos('5', 100), attachments('6', 50), videos('7', 100)]);
    const signed = createSignedUrl.mock.calls.length;
    reads.peak = 0;
    reads.started = 0;
    const [exp, list, vids] = await Promise.all([
      new ItemImagesService(itemsCtx).primaryImagesForServerDecoding(
        fetchRows.rows.map((r) => r.item_id),
      ),
      attachments('6', 50),
      videos('7', 100),
    ]);
    expect(createSignedUrl.mock.calls.length).toBe(signed);
    expect(exp.size).toBe(100);
    expect(list).toHaveLength(50);
    expect(vids.size).toBe(100);
    expect(reads.started).toBe(100 + 100 + 100);
    expect(reads.peak).toBeLessThanOrEqual(N);
    idle();
  });
});
