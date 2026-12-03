import { crc32 } from 'node:zlib';

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

/** Every sharp(...) call's arguments, the real sharp doing the work. */
const sharpCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock('sharp', async (importOriginal) => {
  const real = (await importOriginal<{ default: (...a: unknown[]) => unknown }>()).default;
  const wrapped = Object.assign((...args: unknown[]) => {
    sharpCalls.push(args);
    return real(...args);
  }, real);
  return { default: wrapped };
});

import { sniffImage } from './image-signature';
import {
  EVIDENCE_THUMB_MAX_EDGE,
  reencodeWithoutMetadata,
  stripMetadataForServing,
} from './image-reencode';

/**
 * Security invariant (listed in scripts/security-test.sh).
 *
 * PRIVACY PIN (F1-4): a photo's EXIF, GPS location included, never survives
 * into what evidence stores. Real sharp, real bytes: each fixture carries a
 * GPS IFD and a camera make, and the assertion reads the OUTPUT's metadata
 * and bytes. An implementation that kept metadata (withMetadata / keepExif)
 * fails here, and so does one that dropped the orientation tag without
 * applying it (the portrait photo comes out on its side).
 */

const GPS = {
  IFD0: { Make: 'PinCam', Model: 'Privacy 1' },
  IFD3: {
    GPSLatitudeRef: 'N',
    GPSLatitude: '37/1 46/1 30/1',
    GPSLongitudeRef: 'W',
    GPSLongitude: '122/1 25/1 10/1',
  },
};

/** The GPS IFD pointer tag (0x8825) in either byte order. */
function hasGpsIfd(exif: Buffer | undefined): boolean {
  return (
    !!exif && (exif.includes(Buffer.from([0x25, 0x88])) || exif.includes(Buffer.from([0x88, 0x25])))
  );
}

async function fixture(
  format: 'jpeg' | 'png' | 'webp',
  opts: { orientation?: number } = {},
): Promise<Buffer> {
  let img = sharp({
    create: { width: 60, height: 30, channels: 3, background: { r: 10, g: 200, b: 60 } },
  });
  img = format === 'jpeg' ? img.jpeg() : format === 'png' ? img.png() : img.webp();
  img = img.withExif(GPS);
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation });
  return img.toBuffer();
}

describe('reencodeWithoutMetadata', () => {
  it('the fixtures really carry GPS and a camera make (a vacuous test proves nothing)', async () => {
    for (const f of ['jpeg', 'png', 'webp'] as const) {
      const input = await fixture(f);
      const meta = await sharp(input).metadata();
      expect(hasGpsIfd(meta.exif), f).toBe(true);
      expect(input.includes(Buffer.from('PinCam')), f).toBe(true);
    }
  });

  it.each(['jpeg', 'png', 'webp'] as const)(
    '%s: the stored master has no EXIF, no GPS, no camera details',
    async (f) => {
      const out = await reencodeWithoutMetadata(new Uint8Array(await fixture(f)), f);
      expect(out).not.toBeNull();
      const master = Buffer.from(out!.master);
      const meta = await sharp(master).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
      expect(master.includes(Buffer.from('PinCam'))).toBe(false);
      expect(master.includes(Buffer.from('Exif\0\0'))).toBe(false);
    },
  );

  it.each(['jpeg', 'png', 'webp'] as const)(
    '%s: the master keeps its format, so the path extension stays true',
    async (f) => {
      const out = await reencodeWithoutMetadata(new Uint8Array(await fixture(f)), f);
      expect(sniffImage(out!.master)?.kind).toBe(f);
      expect(out!.contentType).toBe(`image/${f}`);
    },
  );

  it('applies the orientation to the pixels before dropping the tag (portrait stays portrait)', async () => {
    const input = await fixture('jpeg', { orientation: 6 });
    expect((await sharp(input).metadata()).orientation).toBe(6);
    const out = await reencodeWithoutMetadata(new Uint8Array(input), 'jpeg');
    const meta = await sharp(Buffer.from(out!.master)).metadata();
    expect(meta.orientation).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([30, 60]);
    expect([out!.width, out!.height]).toEqual([30, 60]);
  });

  it('makes a WEBP thumbnail of the same picture, at most 400 px, with no EXIF either', async () => {
    const big = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#123456' },
    })
      .jpeg()
      .withExif(GPS)
      .toBuffer();
    const out = await reencodeWithoutMetadata(new Uint8Array(big), 'jpeg');
    const meta = await sharp(Buffer.from(out!.thumb)).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(EVIDENCE_THUMB_MAX_EDGE);
    expect(meta.exif).toBeUndefined();
    // A small photo is not blown up for its thumbnail.
    const small = await reencodeWithoutMetadata(new Uint8Array(await fixture('png')), 'png');
    const smallMeta = await sharp(Buffer.from(small!.thumb)).metadata();
    expect([smallMeta.width, smallMeta.height]).toEqual([60, 30]);
  });

  it('answers null for bytes that are not the image they claim to be', async () => {
    expect(
      await reencodeWithoutMetadata(new TextEncoder().encode('<html>not a photo</html>'), 'jpeg'),
    ).toBeNull();
    // A JPEG signature with nothing decodable after it.
    expect(
      await reencodeWithoutMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), 'jpeg'),
    ).toBeNull();
  });

  // ─── Options (maintenance, review 2026-09-27). Exception evidence passes
  // none, so its behaviour is pinned here too: the defaults did not move.

  it('maxInputPixels: refuses (null) an image of more pixels than asked, and takes one of exactly that many', async () => {
    const input = new Uint8Array(await fixture('webp')); // 60 x 30 = 1800 pixels
    expect(await reencodeWithoutMetadata(input, 'webp', { maxInputPixels: 1799 })).toBeNull();
    const at = await reencodeWithoutMetadata(input, 'webp', { maxInputPixels: 1800 });
    expect([at?.width, at?.height]).toEqual([60, 30]);
  });

  it('the pixel limit handed to sharp: 50e6 with no options (exception evidence too), else the one asked for', async () => {
    // 100e6 let a crafted 178 KB WEBP drive the decode to 1.78 GB.
    const input = new Uint8Array(await fixture('jpeg'));
    const limits = () =>
      sharpCalls.map((args) => (args[1] as { limitInputPixels?: number }).limitInputPixels);
    sharpCalls.length = 0;
    await reencodeWithoutMetadata(input, 'jpeg');
    expect(new Set(limits())).toEqual(new Set([50_000_000]));
    sharpCalls.length = 0;
    await reencodeWithoutMetadata(input, 'jpeg', { maxInputPixels: 20_000_000 });
    expect(new Set(limits())).toEqual(new Set([20_000_000]));
  });

  // S63: the re-encode opens sharp through the capped decoder
  // (lib/image-decode.ts), so its header rules hold for uploads too.
  it('opens sharp through the capped decoder: the orientation applied there, the colour profile kept', async () => {
    const input = new Uint8Array(await fixture('jpeg', { orientation: 6 }));
    sharpCalls.length = 0;
    await reencodeWithoutMetadata(input, 'jpeg');
    const options = {
      limitInputPixels: 50_000_000,
      autoOrient: true,
      pages: 1,
      failOn: 'warning',
      ignoreIcc: false,
    };
    // The upload's header and decode, then the master's for the thumbnail.
    expect(sharpCalls.map((args) => args[1])).toEqual([options, options, options, options]);
    expect(Buffer.from(sharpCalls[0]![0] as Uint8Array).equals(Buffer.from(input))).toBe(true);
  });

  it('decodes a PNG without its text chunks, and refuses (null) a JPEG of more scans than the decoder reads', async () => {
    const png = await fixture('png');
    const data = Buffer.from('tEXtComment\0made up', 'latin1');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length - 4);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(data));
    const text = Buffer.concat([length, data]);
    const withText = Buffer.concat([png.subarray(0, 33), text, crc, png.subarray(33)]);
    sharpCalls.length = 0;
    const out = await reencodeWithoutMetadata(new Uint8Array(withText), 'png');
    expect(out).not.toBeNull();
    const handed = sharpCalls
      .map(([first]) => Buffer.from(first as Uint8Array))
      .filter((b) => b.subarray(0, 8).equals(png.subarray(0, 8)));
    expect(handed.length).toBeGreaterThan(0);
    for (const b of handed) expect(b.includes(Buffer.from('tEXt'))).toBe(false);
    // 101 scans of a 64 x 64 progressive frame: refused before sharp.
    const scan = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0, 0, 0x12, 0x34]);
    const frame = Buffer.from([
      0xff, 0xc2, 0, 17, 8, 0, 64, 0, 64, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
    ]);
    const scans = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      frame,
      ...Array<Buffer>(101).fill(scan),
      Buffer.from([0xff, 0xd9]),
    ]);
    sharpCalls.length = 0;
    expect(await reencodeWithoutMetadata(new Uint8Array(scans), 'jpeg')).toBeNull();
    expect(sharpCalls).toEqual([]);
  });

  // S45: the thumbnail's decode of the cleaned master carries the same limit
  // (every sharp call in the web app passes one: sharp-input-limits.guard).
  // The master is this function's own output, so the thumbnail is unchanged.
  it('the thumbnail decode passes the same limit, and the thumbnail is the same file', async () => {
    const input = new Uint8Array(await fixture('jpeg', { orientation: 6 }));
    sharpCalls.length = 0;
    const out = await reencodeWithoutMetadata(input, 'jpeg', { maxInputPixels: 20_000_000 });
    const options = (limitInputPixels: number) => ({
      limitInputPixels,
      autoOrient: true,
      pages: 1,
      failOn: 'warning',
      ignoreIcc: false,
    });
    expect(sharpCalls.map((args) => args[1])).toEqual(Array(4).fill(options(20_000_000)));
    sharpCalls.length = 0;
    await reencodeWithoutMetadata(input, 'jpeg');
    expect(sharpCalls[3]![1]).toEqual(options(50_000_000));
    const before = await sharp(Buffer.from(out!.master))
      .resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    expect(Buffer.from(out!.thumb).equals(before)).toBe(true);
  });

  it.each(['jpeg', 'webp'] as const)(
    '%s: `quality` sets the master quality; the default is 90, byte for byte',
    async (f) => {
      // Photo-like (noise) so the quality shows in the size.
      const raw = Buffer.alloc(160 * 120 * 3);
      for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 7919) % 251;
      const src = await sharp(raw, { raw: { width: 160, height: 120, channels: 3 } })
        [f]({ quality: 95 })
        .toBuffer();
      const input = new Uint8Array(src);
      const byDefault = await reencodeWithoutMetadata(input, f);
      const at90 = await reencodeWithoutMetadata(input, f, { quality: 90 });
      const at75 = await reencodeWithoutMetadata(input, f, { quality: 75 });
      expect(Buffer.from(byDefault!.master).equals(Buffer.from(at90!.master))).toBe(true);
      expect(at75!.master.byteLength).toBeLessThan(at90!.master.byteLength);
      const meta = await sharp(Buffer.from(at75!.master)).metadata();
      expect(meta.format).toBe(f);
      expect(meta.exif).toBeUndefined();
    },
  );

  it('turns sharp’s operation cache off, so no decoded photo is kept after its request (S45)', async () => {
    // sharp's default keeps the last 100 operations and buffers it does not
    // count against its 50 MB: on Linux, ten re-encodes of a progressive
    // 7071 x 7071 JPEG passed 3 GB with it, and stayed near 470 MB without.
    sharp.cache(true);
    expect(sharp.cache()).toMatchObject({ memory: { max: 50 }, items: { max: 100 } });
    expect(
      await reencodeWithoutMetadata(new Uint8Array(await fixture('jpeg')), 'jpeg'),
    ).not.toBeNull();
    expect(sharp.cache()).toMatchObject({
      memory: { current: 0, max: 0 },
      files: { max: 0 },
      items: { current: 0, max: 0 },
    });
  });

  it('png ignores `quality` (lossless)', async () => {
    const input = new Uint8Array(await fixture('png'));
    const byDefault = await reencodeWithoutMetadata(input, 'png');
    const at10 = await reencodeWithoutMetadata(input, 'png', { quality: 10 });
    expect(Buffer.from(byDefault!.master).equals(Buffer.from(at10!.master))).toBe(true);
  });
});

/**
 * PRIVACY PIN (finding 5): the public share route sends every photo through
 * stripMetadataForServing, so a photo stored before #279 (which may still
 * carry GPS) never leaves with it.
 */
describe('stripMetadataForServing', () => {
  it.each(['jpeg', 'png', 'webp'] as const)(
    '%s: the served bytes have no EXIF, GPS, XMP, IPTC or camera details',
    async (f) => {
      const input = await fixture(f);
      expect(hasGpsIfd((await sharp(input).metadata()).exif)).toBe(true);
      const out = await stripMetadataForServing(new Uint8Array(input), f);
      expect(out).not.toBeNull();
      const bytes = Buffer.from(out!.bytes);
      const meta = await sharp(bytes).metadata();
      expect(meta.format).toBe(f);
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
      expect(bytes.includes(Buffer.from('PinCam'))).toBe(false);
      expect(bytes.includes(Buffer.from('Exif\0\0'))).toBe(false);
      expect(out!.contentType).toBe(`image/${f}`);
    },
  );

  it('applies the orientation before dropping the tag (portrait stays portrait)', async () => {
    const out = await stripMetadataForServing(
      new Uint8Array(await fixture('jpeg', { orientation: 6 })),
      'jpeg',
    );
    const meta = await sharp(Buffer.from(out!.bytes)).metadata();
    expect(meta.orientation).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([30, 60]);
  });

  it('decodes through the capped decoder: a picture outside its limits is not served, and a PNG reaches sharp without its text', async () => {
    const frame = (r: number) =>
      sharp({ create: { width: 16, height: 12, channels: 3, background: { r, g: 0, b: 0 } } })
        .png()
        .toBuffer();
    const animated = await sharp([await frame(10), await frame(200)], { join: { animated: true } })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    sharpCalls.length = 0;
    expect(await stripMetadataForServing(new Uint8Array(animated), 'webp')).toBeNull();
    expect(sharpCalls).toEqual([]);
    const png = await sharp({
      create: { width: 20, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    const text = Buffer.alloc(8 + 4 + 64 * 1024);
    text.writeUInt32BE(64 * 1024, 0);
    text.write('tEXt', 4, 'latin1');
    text.write('Comment', 8, 'latin1');
    text.writeUInt32BE(crc32(text.subarray(4, text.length - 4)), text.length - 4);
    const withText = Buffer.concat([png.subarray(0, 33), text, png.subarray(33)]);
    sharpCalls.length = 0;
    const out = await stripMetadataForServing(new Uint8Array(withText), 'png');
    expect(out).not.toBeNull();
    const handed = sharpCalls.map(([first]) => Buffer.from(first as Uint8Array));
    expect(handed.length).toBeGreaterThan(0);
    expect(handed.some((b) => b.includes(Buffer.from('tEXt')))).toBe(false);
  });

  it('fails closed: undecodable bytes give null, never the input', async () => {
    expect(
      await stripMetadataForServing(new TextEncoder().encode('<html>not a photo</html>'), 'jpeg'),
    ).toBeNull();
    expect(
      await stripMetadataForServing(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), 'jpeg'),
    ).toBeNull();
  });

  it('L1 — a JPEG cut short (no end marker, some rows missing) that carries GPS is served as a clean image', async () => {
    const whole = await sharp({
      create: { width: 160, height: 160, channels: 3, background: { r: 90, g: 30, b: 160 } },
    })
      .jpeg({ quality: 90 })
      .withExif(GPS)
      .toBuffer();
    expect(whole.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    const cut = whole.subarray(0, whole.length - Math.floor(whole.length / 5));
    expect(hasGpsIfd((await sharp(cut).metadata()).exif)).toBe(true);
    const out = await stripMetadataForServing(new Uint8Array(cut), 'jpeg');
    expect(out).not.toBeNull();
    const bytes = Buffer.from(out!.bytes);
    const meta = await sharp(bytes).metadata();
    expect(meta.format).toBe('jpeg');
    expect([meta.width, meta.height]).toEqual([160, 160]);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(bytes.includes(Buffer.from('PinCam'))).toBe(false);
  });

  it('L1 — a photo-like JPEG with GPS cut 2% and 10% short is served clean, at full size', async () => {
    const w = 320;
    const h = 240;
    const raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 7919 + (i >> 5) * 31) % 256;
    const whole = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
      .jpeg({ quality: 90 })
      .withExif(GPS)
      .toBuffer();
    for (const frac of [0.02, 0.1]) {
      const cut = whole.subarray(0, whole.length - Math.floor(whole.length * frac));
      const out = await stripMetadataForServing(new Uint8Array(cut), 'jpeg');
      expect(out, String(frac)).not.toBeNull();
      const meta = await sharp(Buffer.from(out!.bytes)).metadata();
      expect([meta.width, meta.height]).toEqual([w, h]);
      expect(meta.exif).toBeUndefined();
      expect(Buffer.from(out!.bytes).includes(Buffer.from('PinCam'))).toBe(false);
    }
  });

  it('L1 — garbage, and a JPEG cut inside its header, still give no bytes', async () => {
    expect(
      await stripMetadataForServing(new TextEncoder().encode('not a photo at all'), 'jpeg'),
    ).toBeNull();
    const whole = await fixture('jpeg');
    expect(await stripMetadataForServing(new Uint8Array(whole.subarray(0, 40)), 'jpeg')).toBeNull();
  });

  it('L1 — only the serving path tolerates a cut-short file: the upload re-encode still refuses it', async () => {
    const whole = await sharp({
      create: { width: 160, height: 160, channels: 3, background: '#5a1ea0' },
    })
      .jpeg()
      .toBuffer();
    const cut = whole.subarray(0, whole.length - Math.floor(whole.length / 5));
    expect(await reencodeWithoutMetadata(new Uint8Array(cut), 'jpeg')).toBeNull();
  });

  it('fails closed past the pixel limit, and passes a limit on every sharp call', async () => {
    const input = await fixture('png');
    sharpCalls.length = 0;
    expect(
      await stripMetadataForServing(new Uint8Array(input), 'png', { maxInputPixels: 100 }),
    ).toBeNull();
    await stripMetadataForServing(new Uint8Array(input), 'png');
    for (const args of sharpCalls) {
      expect((args[1] as { limitInputPixels?: number } | undefined)?.limitInputPixels).toEqual(
        expect.any(Number),
      );
    }
  });
});

describe('a busy picture decoder is not a refused photo', () => {
  it('reencodeWithoutMetadata passes DecodeBusy on; bytes it cannot read still answer null', async () => {
    const { DecodeBusy } = await import('./image-decode');
    const { whileHeavySlotFull } = await import('@/test/heavy-slot');
    // A progressive JPEG decodes in the one-at-a-time slot.
    const heavy = new Uint8Array(
      await sharp({ create: { width: 64, height: 48, channels: 3, background: '#368' } })
        .jpeg({ progressive: true })
        .toBuffer(),
    );
    await whileHeavySlotFull(async () => {
      await expect(reencodeWithoutMetadata(heavy, 'jpeg')).rejects.toBeInstanceOf(DecodeBusy);
    });
    await expect(reencodeWithoutMetadata(heavy, 'jpeg')).resolves.not.toBeNull();
    await expect(
      reencodeWithoutMetadata(new Uint8Array([0xff, 0xd8, 0xff]), 'jpeg'),
    ).resolves.toBeNull();
  });
});
