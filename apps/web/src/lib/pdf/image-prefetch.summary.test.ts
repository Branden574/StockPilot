// A prefetch call with many broken pictures writes one summary warn line, not
// one line per picture. The line carries the count and a few reasons, never a
// full URL or a signed-URL token.
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { cacheStore } = vi.hoisted(() => ({ cacheStore: new Map<string, unknown>() }));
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

import { prefetchImagesAsDataUris } from './image-prefetch';

const STORAGE = 'https://proj.supabase.co';
const urlFor = (n: number) =>
  `${STORAGE}/storage/v1/object/sign/item-images/org/item/p${n}.webp?token=made-up-secret-${n}`;
const NOT_A_PICTURE = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 5, 6, 7, 8]);

const fetchSpy = vi.fn();
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  cacheStore.clear();
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  process.env.NEXT_PUBLIC_SUPABASE_URL = STORAGE;
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const entries = (n: number) => Array.from({ length: n }, (_, i) => [i, urlFor(i)] as const);

describe('one summary line per prefetch call', () => {
  it('ten failed fetches write one line with the count and a bounded sample', async () => {
    fetchSpy.mockImplementation(async () => new Response('no', { status: 503 }));
    const out = await prefetchImagesAsDataUris(entries(10));
    expect([...out.values()].every((v) => v === null)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    expect(line).toContain('10 of 10');
    expect(line).not.toContain('token');
    expect(line).not.toContain('made-up-secret');
    expect(line).not.toContain('?');
    expect(line.length).toBeLessThan(600);
  });

  it('unreadable pictures count in the same single line, beside failed fetches', async () => {
    const good = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    fetchSpy.mockImplementation(async (u: string) => {
      const n = Number(/p(\d+)\.webp/.exec(String(u))![1]);
      if (n === 0) return new Response(new Uint8Array(good), { status: 200 });
      if (n % 2) return new Response('no', { status: 503 });
      return new Response(new Uint8Array(NOT_A_PICTURE), { status: 200 });
    });
    const out = await prefetchImagesAsDataUris(entries(9), { maxEdgePx: 40 });
    expect(out.get(0)).toMatch(/^data:image\/jpeg;base64,/);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    expect(line).toContain('8 of 9');
    expect(line).not.toContain('made-up-secret');
  });

  it('writes nothing when every picture is fine', async () => {
    const good = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#336699' },
    })
      .webp()
      .toBuffer();
    fetchSpy.mockImplementation(async () => new Response(new Uint8Array(good), { status: 200 }));
    await prefetchImagesAsDataUris(entries(3));
    expect(warn).not.toHaveBeenCalled();
  });
});
