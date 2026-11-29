import { describe, expect, it } from 'vitest';

import {
  HEIF_FTYP_MAX_BYTES,
  HEIF_MAX_TOP_LEVEL_BOXES_WALKED,
  heifStructure,
  jpegStructure,
  pictureStructure,
  pixelsOf,
  pngStructure,
  webpStructure,
} from './image-structure';

// ---------------------------------------------------------------------------
// Part 6, stage 6d: where a picture ends by its own structure, walked
// forward from its first byte, and the size its header states. Every
// fixture is a tiny made-up picture built here, shaped like what ordinary
// producers write (a phone camera's JPEG with its EXIF thumbnail, a
// progressive JPEG, a PNG in several IDAT chunks, an extended WebP, an
// iPhone-shaped HEIC); none is decoded, so no pixel data is real.
// ---------------------------------------------------------------------------

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const be16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff];
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

function concat(...parts: Array<Uint8Array | number[]>): Uint8Array {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}

// ── PNG ──

function pngChunk(type: string, data: number[] | Uint8Array = []): Uint8Array {
  const body = data instanceof Uint8Array ? data : Uint8Array.from(data);
  return concat(be32(body.length), ascii(type), body, [0, 0, 0, 0]);
}
function png(width: number, height: number, ...middle: Uint8Array[]): Uint8Array {
  return concat(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk('IHDR', [...be32(width), ...be32(height), 8, 6, 0, 0, 0]),
    ...middle,
    pngChunk('IEND'),
  );
}

// ── JPEG ──

const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  ...be16(body.length + 2),
  ...body,
];
const sof = (marker: number, width: number, height: number) =>
  segment(marker, [8, ...be16(height), ...be16(width), 1, 1, 0x11, 0]);
const sos = segment(0xda, [1, 1, 0, 0, 0x3f, 0]);
/** Entropy-coded bytes as encoders write them: a stuffed zero after each FF, and a restart marker. */
const scanData = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0x78];
/** An APP1 holding an EXIF thumbnail: a whole small JPEG, its own end marker included. */
const exifApp1 = segment(0xe1, [
  ...ascii('Exif'),
  0,
  0,
  ...[0xff, 0xd8],
  ...sof(0xc0, 4, 3),
  ...sos,
  0x11,
  0x22,
  0xff,
  0xd9,
]);

function cameraJpeg(width = 4032, height = 3024): Uint8Array {
  return concat(
    [0xff, 0xd8],
    exifApp1,
    segment(0xdb, new Array(65).fill(1)),
    sof(0xc0, width, height),
    segment(0xc4, new Array(20).fill(0)),
    sos,
    scanData,
    [0xff, 0xd9],
  );
}

function progressiveJpeg(): Uint8Array {
  return concat(
    [0xff, 0xd8],
    segment(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    sof(0xc2, 640, 480),
    segment(0xc4, new Array(20).fill(0)),
    sos,
    scanData,
    segment(0xc4, new Array(20).fill(0)),
    sos,
    scanData,
    [0xff, 0xd9],
  );
}

// ── WebP ──

function riff(...chunks: number[][]): Uint8Array {
  const body = concat(ascii('WEBP'), ...chunks);
  return concat(ascii('RIFF'), le32(body.length), body);
}
const webpChunk = (type: string, data: number[]) => [
  ...ascii(type),
  ...le32(data.length),
  ...data,
  ...(data.length % 2 === 1 ? [0] : []),
];
const vp8x = (width: number, height: number) =>
  webpChunk('VP8X', [
    0x10,
    0,
    0,
    0,
    (width - 1) & 0xff,
    ((width - 1) >> 8) & 0xff,
    ((width - 1) >> 16) & 0xff,
    (height - 1) & 0xff,
    ((height - 1) >> 8) & 0xff,
    ((height - 1) >> 16) & 0xff,
  ]);
const vp8 = (width: number, height: number) =>
  webpChunk('VP8 ', [
    0,
    0,
    0,
    0x9d,
    0x01,
    0x2a,
    width & 0xff,
    width >> 8,
    height & 0xff,
    height >> 8,
    1,
  ]);

// ── HEIC / AVIF ──

const box = (type: string, ...body: Array<number[] | Uint8Array>) => {
  const inner = concat(...body);
  return concat(be32(8 + inner.length), ascii(type), inner);
};
const fullBox = (type: string, ...body: Array<number[] | Uint8Array>) =>
  box(type, [0, 0, 0, 0], ...body);
const ftyp = (major = 'heic', compatible = ['mif1', 'heic']) =>
  box('ftyp', ascii(major), [0, 0, 0, 0], ...compatible.map(ascii));
const ispe = (width: number, height: number) => fullBox('ispe', be32(width), be32(height));
const meta = (width: number, height: number) =>
  fullBox(
    'meta',
    fullBox('hdlr', [0, 0, 0, 0], ascii('pict'), new Array(13).fill(0)),
    fullBox('pitm', be16(1)),
    box('iprp', box('ipco', ispe(width, height)), fullBox('ipma', be32(1), be16(1), [1, 0x81])),
  );
function iphoneHeic(width = 4032, height = 3024): Uint8Array {
  return concat(ftyp(), meta(width, height), box('mdat', new Array(64).fill(0x5a)));
}

describe('pngStructure: chunk by chunk to the first IEND', () => {
  it('a PNG in several IDAT chunks, with text and colour chunks, ends at its IEND', () => {
    const file = png(
      1200,
      800,
      pngChunk('sRGB', [0]),
      pngChunk('tEXt', ascii('Software\0editor')),
      pngChunk('IDAT', new Array(40).fill(7)),
      pngChunk('IDAT', new Array(40).fill(9)),
    );
    expect(pngStructure(file)).toEqual({ end: file.length, width: 1200, height: 800 });
  });

  it('the IEND bytes inside a chunk are data, not the end', () => {
    const file = png(10, 10, pngChunk('IDAT', ascii('xxIENDxx')));
    expect(pngStructure(file).end).toBe(file.length);
  });

  it('bytes after the IEND are outside the structure', () => {
    const file = png(10, 10);
    expect(pngStructure(concat(file, new Array(9).fill(1))).end).toBe(file.length);
  });

  it('a chunk that runs past the file, or a type that is not letters, is an end not reached', () => {
    const cut = png(10, 10, pngChunk('IDAT', new Array(40).fill(7))).subarray(0, 60);
    expect(pngStructure(cut)).toEqual({ end: null, width: 10, height: 10 });
    const odd = png(10, 10, concat(be32(2), [0x31, 0x32, 0x33, 0x34], [1, 2], [0, 0, 0, 0]));
    expect(pngStructure(odd).end).toBeNull();
  });
});

describe('jpegStructure: segments and scans to its own end marker', () => {
  it('a camera JPEG: the end marker of the EXIF thumbnail is inside its segment, the size is the frame', () => {
    const file = cameraJpeg();
    expect(jpegStructure(file)).toEqual({ end: file.length, width: 4032, height: 3024 });
  });

  it('a progressive JPEG of several scans ends after its last scan', () => {
    const file = progressiveJpeg();
    expect(jpegStructure(file)).toEqual({ end: file.length, width: 640, height: 480 });
  });

  it('fill bytes before a marker, and a stray byte between segments, are passed over', () => {
    const file = concat(
      [0xff, 0xd8],
      [0xff, 0xff],
      sof(0xc0, 8, 8),
      [0x00],
      sos,
      scanData,
      [0xff, 0xff, 0xd9],
    );
    expect(jpegStructure(file)).toEqual({ end: file.length, width: 8, height: 8 });
  });

  it('the end is the first end marker of its own, so a second picture after it is outside', () => {
    const first = cameraJpeg();
    expect(jpegStructure(concat(first, cameraJpeg(1920, 1080))).end).toBe(first.length);
  });

  it('a file that stops inside a scan, or opens a second picture first, is an end not reached', () => {
    expect(jpegStructure(cameraJpeg().subarray(0, 120)).end).toBeNull();
    expect(
      jpegStructure(concat([0xff, 0xd8, 0xff, 0xd8], sof(0xc0, 8, 8), [0xff, 0xd9])).end,
    ).toBeNull();
  });
});

describe('webpStructure: chunk by chunk inside the RIFF size', () => {
  it('an extended WebP with an odd-sized chunk and its pad byte ends where its RIFF size says', () => {
    const file = riff(vp8x(3000, 2000), webpChunk('ICCP', [1, 2, 3]), vp8(3000, 2000));
    expect(webpStructure(file)).toEqual({ end: file.length, width: 3000, height: 2000 });
  });

  it('bytes after the RIFF size are outside the structure', () => {
    const file = riff(vp8(64, 64));
    expect(webpStructure(concat(file, [9, 9, 9])).end).toBe(file.length);
  });

  it('a RIFF size past the file: the end is where the last whole chunk stops', () => {
    const whole = riff(vp8(64, 64), webpChunk('EXIF', new Array(30).fill(1)));
    const cut = whole.subarray(0, whole.length - 10);
    expect(webpStructure(cut).end).toBe(whole.length - 38);
  });
});

describe('heifStructure: the top-level boxes from an ftyp', () => {
  it('an iPhone-shaped HEIC (ftyp, meta, mdat) ends after mdat, sized by its ispe', () => {
    const file = iphoneHeic();
    expect(heifStructure(file)).toEqual({ end: file.length, width: 4032, height: 3024 });
    expect(pictureStructure(file, 'heic')).toEqual(heifStructure(file));
  });

  it('zero padding after the last box is not a box', () => {
    const file = iphoneHeic();
    expect(heifStructure(concat(file, new Array(16).fill(0))).end).toBe(file.length);
  });

  it('a last box of size 0 runs to the end of the file', () => {
    const file = concat(
      ftyp('avif', ['avif', 'mif1']),
      meta(800, 600),
      be32(0),
      ascii('mdat'),
      [1, 2, 3, 4],
    );
    expect(heifStructure(file)).toEqual({ end: file.length, width: 800, height: 600 });
  });

  it('a file that does not open with an ftyp that fits is malformed', () => {
    expect(heifStructure(concat(box('free', [0, 0, 0, 0]), iphoneHeic())).malformed).toBe('ftyp');
    expect(heifStructure(concat(be32(64), ascii('ftypheic'), [0, 0, 0, 0])).malformed).toBe('ftyp');
    expect(heifStructure(box('ftyp', ascii('heic'))).malformed).toBe('ftyp');
    const large = box(
      'ftyp',
      ascii('heic'),
      [0, 0, 0, 0],
      new Array(HEIF_FTYP_MAX_BYTES).fill(0x61),
    );
    expect(heifStructure(large).malformed).toBe('ftyp');
  });

  it('past the box count the walk takes, it says so', () => {
    const many = concat(
      ftyp(),
      ...Array.from({ length: HEIF_MAX_TOP_LEVEL_BOXES_WALKED }, () => box('free')),
    );
    expect(heifStructure(many).tooManyBoxes).toBe(true);
    const fewer = concat(
      ftyp(),
      ...Array.from({ length: HEIF_MAX_TOP_LEVEL_BOXES_WALKED - 1 }, () => box('free')),
    );
    expect(heifStructure(fewer)).toMatchObject({ end: fewer.length });
  });
});

describe('pixelsOf', () => {
  it('is the stated width times height, or null when no size was read', () => {
    expect(pixelsOf({ end: 1, width: 4032, height: 3024 })).toBe(4032 * 3024);
    expect(pixelsOf({ end: 1, width: null, height: 3024 })).toBeNull();
  });
});
