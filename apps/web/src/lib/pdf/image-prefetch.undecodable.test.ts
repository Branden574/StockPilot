// A picture fetched fine that the decoder cannot read is remembered as such
// for a short while, so the same file is not fetched and decoded again on
// every PDF; a failed fetch, a busy decoder, a decode that ran out of time or
// memory are never remembered.
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { cacheStore, busy } = vi.hoisted(() => ({
  // The data cache within one process: an answer stored by key parts and
  // arguments; a throw stores nothing.
  cacheStore: new Map<string, unknown>(),
  busy: { on: false, error: null as Error | null },
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>, keyParts: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args]);
      if (cacheStore.has(key)) return cacheStore.get(key);
      const value = await fn(...args);
      cacheStore.set(key, value);
      return value;
    },
}));
vi.mock('@/lib/image-decode', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/image-decode')>();
  return {
    ...real,
    withCappedImage: (...args: Parameters<typeof real.withCappedImage>) => {
      if (busy.on) return Promise.reject(new real.DecodeBusy('made-up busy slot'));
      if (busy.error) return Promise.reject(busy.error);
      return real.withCappedImage(...args);
    },
  };
});

import { PDF_UNDECODABLE_REMEMBER_SEC, prefetchImagesAsDataUris } from './image-prefetch';

const STORAGE = 'https://proj.supabase.co';
const URL_A = `${STORAGE}/storage/v1/object/sign/item-images/org/item/a.webp?token=made-up`;
const NOT_A_PICTURE = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 5, 6, 7, 8]);

const fetchSpy = vi.fn();

function answer(bytes: Uint8Array) {
  return async () =>
    new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/webp' } });
}

async function one(maxEdgePx?: number): Promise<string | null | undefined> {
  const out = await prefetchImagesAsDataUris(
    [['a', URL_A] as const],
    maxEdgePx ? { maxEdgePx } : {},
  );
  return out.get('a');
}

beforeEach(() => {
  cacheStore.clear();
  busy.on = false;
  busy.error = null;
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  process.env.NEXT_PUBLIC_SUPABASE_URL = STORAGE;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-08-01T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an unreadable picture is remembered for a short while', () => {
  it(`is not fetched again for ${PDF_UNDECODABLE_REMEMBER_SEC} s, then is fetched and decoded once more`, async () => {
    expect(PDF_UNDECODABLE_REMEMBER_SEC).toBe(600);
    fetchSpy.mockImplementation(answer(NOT_A_PICTURE));
    expect(await one()).toBeNull();
    expect(await one()).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    // The sized path has its own entry.
    expect(await one(40)).toBeNull();
    expect(await one(40)).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // After the window the file is looked at again; now readable, it prints.
    vi.setSystemTime(new Date(Date.now() + PDF_UNDECODABLE_REMEMBER_SEC * 1000));
    const good = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    fetchSpy.mockImplementation(answer(good));
    expect(await one()).toMatch(/^data:image\/jpeg;base64,/);
    expect(await one()).toMatch(/^data:image\/jpeg;base64,/);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('still unreadable after the window: fetched once more, then remembered again', async () => {
    fetchSpy.mockImplementation(answer(NOT_A_PICTURE));
    expect(await one()).toBeNull();
    vi.setSystemTime(new Date(Date.now() + PDF_UNDECODABLE_REMEMBER_SEC * 1000 + 1));
    expect(await one()).toBeNull();
    expect(await one()).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('a failed fetch is not remembered', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('no', { status: 503 }));
    expect(await one()).toBeNull();
    const good = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    fetchSpy.mockImplementation(answer(good));
    expect(await one()).toMatch(/^data:image\/jpeg;base64,/);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('a busy decoder is not remembered', async () => {
    const good = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    fetchSpy.mockImplementation(answer(good));
    busy.on = true;
    expect(await one()).toBeNull();
    expect(await one(40)).toBeNull();
    expect(cacheStore.size).toBe(0);
    busy.on = false;
    expect(await one()).toMatch(/^data:image\/jpeg;base64,/);
    expect(await one(40)).toMatch(/^data:image\/jpeg;base64,/);
  });

  // The messages sharp 0.35.5 (libvips 8.18.7) gives: a decode past its
  // timeout() (seen from the installed sharp), and libvips' memory failure
  // (its message text, from the installed libvips).
  it.each([
    ['ran out of time', 'timeout: 57% complete\nVipsImage: killed for image "temp-1"'],
    ['ran out of memory', 'vips_tracked: out of memory -- size == 512MB'],
    ['failed in a way not recognised', 'something else went wrong'],
  ])('a decode that %s is not remembered', async (_what, message) => {
    const good = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    fetchSpy.mockImplementation(answer(good));
    busy.error = new Error(message);
    expect(await one()).toBeNull();
    expect(await one(40)).toBeNull();
    expect(cacheStore.size).toBe(0);
    busy.error = null;
    expect(await one()).toMatch(/^data:image\/jpeg;base64,/);
    expect(await one(40)).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('a picture sharp finds damaged is remembered', async () => {
    const whole = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    // The same picture with its last bytes missing.
    fetchSpy.mockImplementation(answer(whole.subarray(0, Math.floor(whole.length * 0.6))));
    expect(await one()).toBeNull();
    expect(await one()).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
