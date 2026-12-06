// One document's heavy decodes are held to DOCUMENT_HEAVY_AT_ONCE at the
// decoder's one-at-a-time slot, so several documents together cannot fill its
// queue; light decodes are not held back. And which decode failures are the
// picture's (remembered by the PDF prefetch) and which are not.
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>) =>
    (...args: unknown[]) =>
      fn(...args),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/server/services/item-images', () => ({ ItemImagesService: vi.fn() }));

import { fetchExportImageBytes } from '@/lib/exports/export-images';
import {
  DecodeBusy,
  DecodeRefused,
  DOCUMENT_HEAVY_AT_ONCE,
  failedOnThePicture,
  heavyDecodesWaiting,
  HEAVY_MAX_WAITING,
  inHeavySlot,
  pngFitInside,
  withHeavyShare,
} from '@/lib/image-decode';
import { prefetchImagesAsDataUris } from '@/lib/pdf/image-prefetch';

const STORAGE = 'https://proj.supabase.co';

/** A progressive JPEG: the decoder reads every one in the heavy slot. */
function heavyJpeg(width = 48, height = 48): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#4a7' } })
    .jpeg({ progressive: true })
    .toBuffer();
}

/** A baseline JPEG this small decodes beside others (light). */
function lightJpeg(): Promise<Buffer> {
  return sharp({ create: { width: 48, height: 48, channels: 3, background: '#a74' } })
    .jpeg()
    .toBuffer();
}

/** Takes the slot until the returned release is called. */
function holdTheSlot(): { release: () => void; done: Promise<void> } {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, done: inHeavySlot(() => held) };
}

/** The most heavy decodes seen waiting, sampled on every turn of the loop
 *  until stop() is called. */
function watchWaiting(): { stop: () => number } {
  let most = 0;
  let on = true;
  const tick = () => {
    most = Math.max(most, heavyDecodesWaiting());
    if (on) setImmediate(tick);
  };
  tick();
  return {
    stop() {
      on = false;
      return Math.max(most, heavyDecodesWaiting());
    },
  };
}

/** Waits until the waiting count has stayed at `n` for a while. */
async function settlesAt(n: number): Promise<void> {
  await vi.waitFor(() => expect(heavyDecodesWaiting()).toBe(n), { timeout: 10_000 });
  await new Promise((r) => setTimeout(r, 100));
  expect(heavyDecodesWaiting()).toBe(n);
}

const fetchSpy = vi.fn();

beforeEach(() => {
  fetchSpy.mockReset();
  vi.stubGlobal('fetch', fetchSpy);
  process.env.NEXT_PUBLIC_SUPABASE_URL = STORAGE;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('one document at the heavy slot', () => {
  it('is held to two', () => {
    expect(DOCUMENT_HEAVY_AT_ONCE).toBe(2);
    expect(HEAVY_MAX_WAITING).toBe(56);
  });

  it('5 PDF prefetches of 24 heavy pictures each never have more than 10 waiting, and all print', async () => {
    const bytes = await heavyJpeg();
    fetchSpy.mockImplementation(
      async () =>
        new Response(new Uint8Array(bytes), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        }),
    );
    const slot = holdTheSlot();
    const watch = watchWaiting();
    const renders = Array.from({ length: 5 }, (_, r) =>
      prefetchImagesAsDataUris(
        Array.from(
          { length: 24 },
          (_, i) =>
            [
              `r${r}-${i}`,
              `${STORAGE}/storage/v1/object/sign/item-images/org/item/r${r}-${i}.jpg?token=made-up`,
            ] as const,
        ),
        { maxEdgePx: 40 },
      ),
    );
    // With the slot taken nothing finishes: this is the most that can wait.
    await settlesAt(5 * DOCUMENT_HEAVY_AT_ONCE);
    slot.release();
    await slot.done;
    const results = await Promise.all(renders);
    expect(watch.stop()).toBeLessThanOrEqual(10);
    for (const result of results) {
      expect(result.size).toBe(24);
      for (const uri of result.values()) expect(uri).toMatch(/^data:image\/jpeg;base64,/);
    }
  }, 60_000);

  it('an export of 12 heavy pictures has at most two waiting, and embeds them all', async () => {
    // Over the 1024 px an unchanged JPEG may have, so each is decoded.
    const bytes = await heavyJpeg(1100, 40);
    const fetchImpl = vi.fn(
      async () =>
        new Response(new Uint8Array(bytes), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        }),
    ) as unknown as typeof fetch;
    const urls = new Map(
      Array.from({ length: 12 }, (_, i) => [`id${i}`, `${STORAGE}/x/${i}.jpg`] as const),
    );
    const slot = holdTheSlot();
    const watch = watchWaiting();
    const exporting = fetchExportImageBytes(urls, { fetchImpl, sleep: async () => {} });
    await settlesAt(DOCUMENT_HEAVY_AT_ONCE);
    slot.release();
    await slot.done;
    const out = await exporting;
    expect(watch.stop()).toBeLessThanOrEqual(DOCUMENT_HEAVY_AT_ONCE);
    expect(out.images.size).toBe(12);
    expect(out.skipped).toBe(0);
  }, 60_000);

  it('light decodes are not held back while its heavy ones wait', async () => {
    const heavy = await heavyJpeg();
    const light = await lightJpeg();
    const slot = holdTheSlot();
    let heavyDone = 0;
    const result = withHeavyShare(async () => {
      const heavies = Array.from({ length: 4 }, () =>
        pngFitInside(heavy, ['jpeg'], 20).then(() => heavyDone++),
      );
      const lights = await Promise.all(
        Array.from({ length: 4 }, () => pngFitInside(light, ['jpeg'], 20)),
      );
      expect(lights).toHaveLength(4);
      expect(heavyDone).toBe(0);
      expect(heavyDecodesWaiting()).toBe(DOCUMENT_HEAVY_AT_ONCE);
      slot.release();
      await Promise.all(heavies);
    });
    await result;
    await slot.done;
    expect(heavyDone).toBe(4);
  });

  it("drops the document's waiting heavy decodes when its request ends", async () => {
    const heavy = await heavyJpeg();
    const slot = holdTheSlot();
    const ended = new AbortController();
    const outcomes = withHeavyShare(
      () => Promise.allSettled(Array.from({ length: 5 }, () => pngFitInside(heavy, ['jpeg'], 20))),
      ended.signal,
    );
    await settlesAt(DOCUMENT_HEAVY_AT_ONCE);
    ended.abort();
    const settled = await outcomes;
    slot.release();
    await slot.done;
    expect(settled.every((s) => s.status === 'rejected' && s.reason instanceof DecodeBusy)).toBe(
      true,
    );
    expect(heavyDecodesWaiting()).toBe(0);
  });
});

describe('failedOnThePicture', () => {
  /** The error the installed sharp gives for `bytes`, read directly. */
  async function sharpError(bytes: Uint8Array): Promise<unknown> {
    try {
      await sharp(bytes, { failOn: 'warning', pages: 1 }).resize(16).png().toBuffer();
    } catch (err) {
      return err;
    }
    throw new Error('sharp read it');
  }

  it.each(['jpeg', 'png', 'webp', 'gif'] as const)(
    "is true for sharp's error on a %s with its end missing",
    async (kind) => {
      const whole = await sharp({
        create: { width: 40, height: 40, channels: 3, background: '#357' },
      })
        [kind]()
        .toBuffer();
      const err = await sharpError(whole.subarray(0, Math.floor(whole.length * 0.6)));
      expect(failedOnThePicture(err)).toBe(true);
    },
  );

  it("is true for sharp's error on bytes that are no picture", async () => {
    expect(failedOnThePicture(await sharpError(new TextEncoder().encode('made-up text')))).toBe(
      true,
    );
  });

  it("is true for the decoder's own refusal, and false for a busy one", () => {
    expect(failedOnThePicture(new DecodeRefused('made-up refusal'))).toBe(true);
    expect(failedOnThePicture(new DecodeBusy('made-up busy'))).toBe(false);
  });

  it('is false for a timeout, memory, or anything not recognised', () => {
    // The timeout as the installed sharp words it (seen from sharp 0.35.5),
    // and libvips' memory failure as the installed libvips words it.
    expect(
      failedOnThePicture(new Error('timeout: 57% complete\nVipsImage: killed for image "temp-1"')),
    ).toBe(false);
    expect(failedOnThePicture(new Error('vips_tracked: out of memory -- size == 512MB'))).toBe(
      false,
    );
    expect(
      failedOnThePicture(
        new Error('Input buffer has corrupt header: heif: Memory allocation error'),
      ),
    ).toBe(false);
    expect(failedOnThePicture(new Error('something else'))).toBe(false);
    expect(failedOnThePicture('not an error')).toBe(false);
  });
});
