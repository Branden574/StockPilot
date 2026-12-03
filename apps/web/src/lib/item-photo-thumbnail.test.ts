import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

/** Every sharp(...) call's arguments, the real sharp doing the work. */
const sharpCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock('sharp', async (importOriginal) => {
  const { recordingSharp } = await import('@/test/image-decode-fixtures');
  const real = (await importOriginal<{ default: (...a: never[]) => unknown }>()).default;
  return { default: recordingSharp(real, sharpCalls) };
});

import {
  AVIF_8192_CROPPED_TO_64,
  IMAGE_LOOKALIKE_SVGS,
  AVIFS_BEHIND_A_FIRST_META,
  OVERSIZED_DERIVED_AVIFS,
} from '@/test/image-decode-fixtures';

import { IMAGE_VARIANTS } from './image-variants.config';
import { makeItemPhotoLqip, makeItemPhotoThumbnail } from './item-photo-thumbnail';

/**
 * The server-made thumbnail the backfill stores for a photo that has none
 * (B31). It must be the file the web uploader makes in the browser, the
 * longest edge 200 px with the aspect kept (the backfill used to crop every
 * photo to a 200 x 200 square), never enlarged, standing the way the photo is
 * shown, as WEBP with no metadata.
 */

async function photo(
  width: number,
  height: number,
  format: 'jpeg' | 'png' | 'webp' = 'jpeg',
  opts: { orientation?: number } = {},
): Promise<Uint8Array> {
  let img = sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } },
  });
  img = format === 'jpeg' ? img.jpeg() : format === 'png' ? img.png() : img.webp();
  img = img.withExif({ IFD0: { Make: 'TestCam' } });
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  return new Uint8Array(await img.toBuffer());
}

async function described(bytes: Uint8Array | null) {
  expect(bytes).not.toBeNull();
  const meta = await sharp(Buffer.from(bytes!)).metadata();
  return {
    format: meta.format,
    width: meta.width,
    height: meta.height,
    exif: meta.exif,
    orientation: meta.orientation,
  };
}

describe('makeItemPhotoThumbnail', () => {
  it('a landscape photo: 200 px wide, aspect kept (not a 200 x 200 crop), as WEBP', async () => {
    expect(await described(await makeItemPhotoThumbnail(await photo(1600, 1200)))).toMatchObject({
      format: 'webp',
      width: 200,
      height: 150,
    });
  });

  it('a portrait photo: 200 px tall', async () => {
    expect(await described(await makeItemPhotoThumbnail(await photo(1200, 1600)))).toMatchObject({
      width: 150,
      height: 200,
    });
  });

  it('a photo smaller than the thumbnail is never enlarged', async () => {
    expect(
      await described(await makeItemPhotoThumbnail(await photo(120, 80, 'png'))),
    ).toMatchObject({
      format: 'webp',
      width: 120,
      height: 80,
    });
  });

  it('applies the EXIF orientation, so a photo stored on its side stands upright, and keeps no metadata', async () => {
    // Stored 1600 x 1200 with orientation 6: a browser shows it 1200 x 1600.
    const input = await photo(1600, 1200, 'jpeg', { orientation: 6 });
    expect((await sharp(Buffer.from(input)).metadata()).orientation).toBe(6);
    const out = await described(await makeItemPhotoThumbnail(input));
    expect(out).toMatchObject({ width: 150, height: 200 });
    expect(out.exif).toBeUndefined();
    expect(out.orientation).toBeUndefined();
  });

  it('takes the size and quality from the shared config the web uploader uses', async () => {
    expect(IMAGE_VARIANTS.thumb).toEqual({ maxDimension: 200, quality: 0.8 });
    const input = await photo(800, 600, 'webp');
    const ours = await makeItemPhotoThumbnail(input);
    const atConfig = await sharp(Buffer.from(input))
      .rotate()
      .resize({ width: 200, height: 200, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    expect(Buffer.from(ours!).equals(atConfig)).toBe(true);
  });

  it('refuses a decode past 50 million pixels, from the header', async () => {
    sharpCalls.length = 0;
    await makeItemPhotoThumbnail(await photo(40, 30));
    const call = sharpCalls.find((args) => args[1] !== undefined);
    expect(call?.[1]).toEqual({
      limitInputPixels: 50_000_000,
      autoOrient: true,
      pages: 1,
      failOn: 'warning',
      ignoreIcc: false,
    });
  });

  // S45: the thumbnail is made by the capped decoder (lib/image-decode.ts),
  // so it reads only PNG, JPEG, WebP and AVIF, AVIF up to 4096 x 4096.
  it('answers null, without calling sharp, for SVG text the upload sniffer calls AVIF', async () => {
    const lookalike = IMAGE_LOOKALIKE_SVGS['SVG after a comment holding ftypavif']!;
    sharpCalls.length = 0;
    expect(await makeItemPhotoThumbnail(new Uint8Array(lookalike))).toBeNull();
    expect(sharpCalls).toEqual([]);
  });

  it('answers null, without calling sharp, for an AVIF over 4096 x 4096', async () => {
    const avif = await sharp({
      create: { width: 4096, height: 4097, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .avif({ effort: 0 })
      .toBuffer();
    sharpCalls.length = 0;
    expect(await makeItemPhotoThumbnail(new Uint8Array(avif))).toBeNull();
    expect(sharpCalls).toEqual([]);
  }, 30_000);

  it('answers null, without calling sharp, for an AVIF coded at 8192 x 8192 and cropped to 64 x 64', async () => {
    sharpCalls.length = 0;
    expect(await makeItemPhotoThumbnail(new Uint8Array(AVIF_8192_CROPPED_TO_64))).toBeNull();
    expect(sharpCalls).toEqual([]);
  });

  it.each(Object.entries({ ...OVERSIZED_DERIVED_AVIFS, ...AVIFS_BEHIND_A_FIRST_META }))(
    'answers null, without calling sharp, for an AVIF whose grid or overlay states more than its ispe, or behind a first meta: %s',
    async (_label, bytes) => {
      sharpCalls.length = 0;
      expect(await makeItemPhotoThumbnail(new Uint8Array(bytes))).toBeNull();
      expect(sharpCalls).toEqual([]);
    },
  );

  it('answers null for bytes that are not an image', async () => {
    expect(
      await makeItemPhotoThumbnail(new TextEncoder().encode('<html>not a photo</html>')),
    ).toBeNull();
    expect(await makeItemPhotoThumbnail(new Uint8Array())).toBeNull();
  });
});

/**
 * Stage 6c-1a: the blur placeholder the phone finalize stores with a phone
 * photo, made on the server as the web uploader makes it in the browser: the
 * longest edge 16 px, WEBP at the shared quality, as a data URL no longer
 * than the shared cap.
 */
describe('makeItemPhotoLqip', () => {
  async function decoded(url: string | null) {
    expect(url).toMatch(/^data:image\/webp;base64,[A-Za-z0-9+/=]+$/);
    const bytes = Buffer.from(url!.slice(url!.indexOf(',') + 1), 'base64');
    const meta = await sharp(bytes).metadata();
    return { format: meta.format, width: meta.width, height: meta.height, exif: meta.exif };
  }

  it('a landscape photo: a 16 px WEBP data URL, aspect kept, no metadata, within the cap', async () => {
    const url = await makeItemPhotoLqip(await photo(1600, 1200));
    expect(await decoded(url)).toEqual({ format: 'webp', width: 16, height: 12, exif: undefined });
    expect(url!.length).toBeLessThanOrEqual(IMAGE_VARIANTS.lqip.maxChars);
  });

  it('applies the EXIF orientation, as the thumbnail does', async () => {
    const url = await makeItemPhotoLqip(await photo(1600, 1200, 'jpeg', { orientation: 6 }));
    expect(await decoded(url)).toMatchObject({ width: 12, height: 16 });
  });

  it('takes the size and quality from the shared config the web uploader uses', async () => {
    expect(IMAGE_VARIANTS.lqip).toMatchObject({ maxDimension: 16, quality: 0.5 });
    const input = await photo(800, 600, 'png');
    const atConfig = await sharp(Buffer.from(input))
      .rotate()
      .resize({ width: 16, height: 16, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 50 })
      .toBuffer();
    expect(await makeItemPhotoLqip(input)).toBe(
      `data:image/webp;base64,${atConfig.toString('base64')}`,
    );
  });

  it('answers null for bytes that are not an image, and for an empty file', async () => {
    expect(
      await makeItemPhotoLqip(new TextEncoder().encode('<html>not a photo</html>')),
    ).toBeNull();
    expect(await makeItemPhotoLqip(new Uint8Array())).toBeNull();
  });

  it('answers null, without calling sharp, for SVG text the upload sniffer calls AVIF', async () => {
    const lookalike = IMAGE_LOOKALIKE_SVGS['SVG after a comment holding ftypavif']!;
    sharpCalls.length = 0;
    expect(await makeItemPhotoLqip(new Uint8Array(lookalike))).toBeNull();
    expect(sharpCalls).toEqual([]);
  });
});

describe('a busy picture decoder', () => {
  it('is passed on (the caller answers "try again"); bytes that cannot be decoded still answer null', async () => {
    const { DecodeBusy } = await import('./image-decode');
    const { whileHeavySlotFull } = await import('@/test/heavy-slot');
    const heavy = new Uint8Array(
      await sharp({ create: { width: 64, height: 48, channels: 3, background: '#368' } })
        .jpeg({ progressive: true })
        .toBuffer(),
    );
    await whileHeavySlotFull(async () => {
      await expect(makeItemPhotoThumbnail(heavy)).rejects.toBeInstanceOf(DecodeBusy);
      await expect(makeItemPhotoLqip(heavy)).rejects.toBeInstanceOf(DecodeBusy);
    });
    await expect(makeItemPhotoThumbnail(heavy)).resolves.not.toBeNull();
    const junk = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
    await expect(makeItemPhotoThumbnail(junk)).resolves.toBeNull();
    await expect(makeItemPhotoLqip(junk)).resolves.toBeNull();
  });
});
