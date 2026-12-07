/**
 * WHAT THE DECODER MAY BE HANDED (S63): the fixed limits every decode of a
 * stored or fetched picture is held to, checked in JavaScript before sharp
 * opens anything. Pure: bytes in, the bytes to decode (or null) out. The one
 * caller is boundedDecodeInput in lib/image-decode.ts.
 *
 * sharp's own limits apply too, and are set by that caller: the pixel limit
 * (checked once the header is read), one page or frame, and a time limit that
 * libvips checks between its operations. Neither of these bounds what the
 * decoder does while it reads a file's header or a single frame, so the rules
 * here bound that: what each format may hold, and, where a file can be cut
 * down without changing its pixels, the bytes the decoder is given. Where the
 * bytes are cut, the decoder can read nothing the rules did not count.
 *
 *   - PNG (pngForDecode): only the chunks that make or change the pixels, each
 *     within a size, the rest dropped.
 *   - JPEG (jpegForDecode): the picture up to its own end marker, its scan and
 *     metadata markers counted over exactly those bytes.
 *   - WebP (webpForDecode): one still picture, no animation, its chunks
 *     filling the file exactly, cut at its own end.
 *   - GIF (gifForDecode): its blocks walked to the trailer, the frames counted
 *     and their extents measured, cut at the trailer.
 *   - AVIF (avifStillPictureSize): a still picture whose every coded item has
 *     its own size, one frame, and bounded references.
 *   - Embedded colour profiles (iccProfileIsPlain): applied only when plain.
 */

import { inflateSync } from 'node:zlib';

import {
  AVIF_MAX_BOXES_INSIDE,
  AVIF_MAX_TOP_LEVEL_BOXES,
  atMostOneOf,
  fieldReader,
  isoBoxes,
  ispeSize,
  jpegStructure,
  onlyBox,
  type IsoBox,
  type Size,
} from '@/lib/image-structure';

// ═══════════════════ limits ═══════════════════

/** The most chunks a PNG may hold. */
export const PNG_MAX_CHUNKS = 65_536;
/** The largest colour profile a PNG may carry, stored and inflated. */
export const PNG_MAX_ICC_BYTES = 4 * 1024 * 1024;
/** The largest EXIF chunk a PNG may carry (EXIF from a camera is under 64 KiB). */
export const PNG_MAX_EXIF_BYTES = 4 * 1024 * 1024;
/** The largest any other kept ancillary chunk may be (all are a few bytes). */
export const PNG_MAX_SMALL_CHUNK_BYTES = 1024;
/** The most IDAT bytes a PNG of `rawBytes` of rows may hold: the rows'
 *  raw size, one eighth more (deflate's fixed codes take at most 9 bits for
 *  a byte, and zlib stores a block it cannot shrink with 5 bytes of
 *  overhead), and 1 KiB for headers and checksums. Real encoders stay far
 *  under it; filler beyond what the rows could need is refused. */
export function pngMaxIdatBytes(rawBytes: number): number {
  return rawBytes + Math.ceil(rawBytes / 8) + 1024;
}

/** The most SOS markers (the byte pair FF DA) a JPEG handed to the decoder
 *  may hold: an honest progressive photo has about ten. Each scan costs a
 *  pass over the whole picture, so this bounds the decode at about twenty
 *  passes' worth of a baseline photo. */
export const JPEG_MAX_SCAN_MARKERS = 100;
/** The most APP1, APP2 and APP13 markers a JPEG handed to the decoder may
 *  hold (libvips keeps each such segment). Photos hold under twenty. */
export const JPEG_MAX_APP_MARKERS = 4096;

/** The most chunks a WebP may hold: a still picture needs at most six (VP8X,
 *  ICCP, ALPH, the picture, EXIF, XMP); the rest are chunks the decoder does
 *  not read, which are not handed on. */
export const WEBP_MAX_CHUNKS = 64;

/** The most frames a GIF may hold; only the first is decoded, but the decoder
 *  reads every frame's header first. */
export const GIF_MAX_FRAMES = 4096;

/** The most items an AVIF may describe: libvips refuses more already. */
export const AVIF_DECODE_MAX_ITEMS = 256;
/** The most properties one item may name. */
export const AVIF_MAX_PROPERTIES_PER_ITEM = 16;
/** The largest av1C property. */
export const AVIF_MAX_AV1C_BYTES = 1024;
/** The most pixels the cells of one grid may hold between them. */
export const AVIF_GRID_MAX_CELL_PIXELS = 2 * 4096 * 4096;
/** The most pixels all coded items of one file may hold between them. */
export const AVIF_MAX_TOTAL_CODED_PIXELS = 3 * 4096 * 4096;
/** The most item ids the references of one file may name between them. */
export const AVIF_MAX_REFERENCE_IDS = 2 * AVIF_DECODE_MAX_ITEMS;
export const AV1_MAX_METADATA_OBUS = 64;
export const AV1_MAX_PADDING_OBUS = 64;
export const AV1_MAX_TILE_GROUPS = 4096;
/** The most leading zero bits of a variable-length number in an AV1
 *  sequence header that every reader of it agrees on. */
export const AV1_MAX_UVLC_LEADING_ZEROS = 20;

/** The largest embedded colour profile applied, and its most tags. */
export const ICC_MAX_BYTES = 4 * 1024 * 1024;
export const ICC_MAX_TAGS = 100;

// ═══════════════════ small readers ═══════════════════

const INT31_MAX = 0x7fffffff;

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The `length` bytes at `start` as Latin-1, or '' past the end. */
function ascii(bytes: Uint8Array, start: number, length: number): string {
  if (start + length > bytes.length) return '';
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function le16(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8);
}

function le32(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
  );
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The offset of the first zero byte from `at`, or `end` when there is none. */
function nextZero(bytes: Uint8Array, at: number, end: number): number {
  let i = at;
  while (i < end && bytes[i] !== 0) i += 1;
  return i;
}

/** How often the byte pair `pair` occurs in `whole`, counted up to one past
 *  `limit`. */
function pairCount(whole: Buffer, pair: Buffer, limit: number): number {
  let count = 0;
  for (
    let at = whole.indexOf(pair);
    at !== -1 && count <= limit;
    at = whole.indexOf(pair, at + 1)
  ) {
    count += 1;
  }
  return count;
}

// ═══════════════════ PNG ═══════════════════

/** An IEND chunk: no data, and its CRC. */
const PNG_IEND_CHUNK = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

/** The ancillary PNG chunks kept for the decoder: those that change how the
 *  pixels are read or shown (transparency, gamma and colour, significant
 *  bits, background, pixel size, EXIF for the orientation, coding-independent
 *  code points and HDR levels). */
const PNG_KEPT_ANCILLARY = new Set([
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'pHYs',
  'eXIf',
  'cICP',
  'mDCV',
  'cLLI',
]);

/** Whether an iCCP chunk's data (`length` bytes at `at`) is a profile name,
 *  compression method 0 and zlib data inflating to at most PNG_MAX_ICC_BYTES. */
function pngIccpWithinLimit(bytes: Uint8Array, at: number, length: number): boolean {
  if (length > PNG_MAX_ICC_BYTES) return false;
  const nameEnd = nextZero(bytes, at, at + Math.min(length, 80));
  if (nameEnd === at || nameEnd >= at + length - 1) return false;
  if (bytes[nameEnd] !== 0 || bytes[nameEnd + 1] !== 0) return false;
  try {
    inflateSync(bytes.subarray(nameEnd + 2, at + length), { maxOutputLength: PNG_MAX_ICC_BYTES });
    return true;
  } catch {
    return false;
  }
}

/** Channels by PNG colour type. */
const PNG_CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * The size of a PNG's rows as its IHDR states them, before compression: for
 * each row one filter byte and the row's pixels at the bit depth and
 * channels of its colour type, rounded up to a byte; for an interlaced
 * picture, the rows of each of the seven passes that holds any pixel. 0 when
 * the IHDR does not read (the header read refuses such a file first).
 */
export function pngRawBytes(bytes: Uint8Array): number {
  if (bytes.length < 29) return 0;
  const view = viewOf(bytes);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const channels = PNG_CHANNELS[bytes[25]!];
  if (!channels) return 0;
  const bits = bytes[24]! * channels;
  const rows = (w: number, h: number) => (w > 0 && h > 0 ? h * (1 + Math.ceil((w * bits) / 8)) : 0);
  if (bytes[28] !== 1) return rows(width, height);
  // Adam7: each pass's first column and row, and steps.
  const passes = [
    [0, 0, 8, 8],
    [4, 0, 8, 8],
    [0, 4, 4, 8],
    [2, 0, 4, 4],
    [0, 2, 2, 4],
    [1, 0, 2, 2],
    [0, 1, 1, 2],
  ] as const;
  let total = 0;
  for (const [x0, y0, dx, dy] of passes) {
    total += rows(Math.ceil((width - x0) / dx), Math.ceil((height - y0) / dy));
  }
  return total;
}

/**
 * The PNG to hand the decoder: only IHDR, PLTE, IDAT, IEND and, before the
 * first IDAT, the first of each chunk in PNG_KEPT_ANCILLARY within its limit.
 * Every other chunk is dropped: text (tEXt, zTXt, iTXt), time, palettes and
 * histograms, animation chunks (the first picture is the IDAT, as libpng
 * reads it), private chunks, and every ancillary chunk after the first IDAT
 * or repeated, which libvips does not read; bytes after IEND are dropped too.
 * An iCCP that does not inflate within PNG_MAX_ICC_BYTES, or a small chunk
 * over PNG_MAX_SMALL_CHUNK_BYTES, is dropped (libpng ignores a damaged
 * profile, and the picture decodes with its colours unconverted). The chunks
 * kept are copied byte for byte, so the pixels decoded are the same. A file
 * that ends exactly after a chunk, with an IDAT read and no IEND, gets an
 * IEND. null for more than PNG_MAX_CHUNKS chunks, a chunk that does not lie
 * inside the file with a name of four letters, an IHDR after the first
 * chunk, an unknown critical chunk (libpng refuses it too), an eXIf over
 * PNG_MAX_EXIF_BYTES, IDAT data larger than the rows the IHDR states could
 * take compressed (pngMaxIdatBytes of pngRawBytes), or no IDAT. The bytes themselves when nothing is
 * dropped.
 */
export function pngForDecode(bytes: Uint8Array): Uint8Array | null {
  const view = viewOf(bytes);
  const kept: Array<[number, number]> = [[0, 8]];
  const keep = (start: number, end: number) => {
    const last = kept[kept.length - 1]!;
    if (last[1] === start) last[1] = end;
    else kept.push([start, end]);
  };
  const seen = new Set<string>();
  const maxIdat = pngMaxIdatBytes(pngRawBytes(bytes));
  let idatBytes = 0;
  let at = 8;
  let chunks = 0;
  let idat = false;
  let ended = false;
  while (at + 12 <= bytes.length) {
    chunks += 1;
    if (chunks > PNG_MAX_CHUNKS) return null;
    const length = view.getUint32(at);
    if (length > INT31_MAX || at + 12 + length > bytes.length) return null;
    for (let i = at + 4; i < at + 8; i += 1) {
      // A chunk's name is four ASCII letters.
      const letter = bytes[i]! | 0x20;
      if (letter < 0x61 || letter > 0x7a) return null;
    }
    const type = ascii(bytes, at + 4, 4);
    const start = at;
    at += 12 + length;
    if (type === 'IHDR' && start !== 8) return null;
    if (type === 'IHDR' || type === 'PLTE' || type === 'IDAT' || type === 'IEND') {
      keep(start, at);
      if (type === 'IDAT') {
        idat = true;
        idatBytes += length;
        if (idatBytes > maxIdat) return null;
      }
      if (type === 'IEND') {
        ended = true;
        break;
      }
      continue;
    }
    // The case of a chunk name's first letter: upper for a critical chunk.
    const critical = (bytes[start + 4]! & 0x20) === 0;
    if (!PNG_KEPT_ANCILLARY.has(type)) {
      if (critical) return null;
      continue;
    }
    if (idat || seen.has(type)) continue;
    seen.add(type);
    if (type === 'eXIf') {
      if (length > PNG_MAX_EXIF_BYTES) return null;
    } else if (type === 'iCCP') {
      if (!pngIccpWithinLimit(bytes, start + 8, length)) continue;
    } else if (length > PNG_MAX_SMALL_CHUNK_BYTES) {
      continue;
    }
    keep(start, at);
  }
  if (!idat || (!ended && at !== bytes.length)) return null;
  const parts = kept.map(([start, end]) => bytes.subarray(start, end));
  if (!ended) return Buffer.concat([...parts, PNG_IEND_CHUNK]);
  if (kept.length === 1 && kept[0]![1] === bytes.length) return bytes;
  return Buffer.concat(parts);
}

// ═══════════════════ JPEG ═══════════════════

const JPEG_SCAN_MARKER = Buffer.from([0xff, 0xda]);
const JPEG_APP_MARKERS = [0xe1, 0xe2, 0xed].map((code) => Buffer.from([0xff, code]));

/**
 * Whether a JPEG is one baseline or extended sequential scan of all its
 * components, which libjpeg decodes row by row without holding the picture:
 * from SOI, every marker exactly where the segment before it ends (no fill
 * bytes, no marker without a length), a frame SOF0 or SOF1 before the first
 * scan header, that scan header naming as many components as the frame, and
 * no other SOS marker (the byte pair FF DA) anywhere after it.
 */
function jpegIsOneFullScan(input: Buffer): boolean {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return false;
  let components = -1;
  let at = 2;
  for (let walked = 0; walked < 1024; walked += 1) {
    if (at + 4 > input.length || input[at] !== 0xff) return false;
    const marker = input[at + 1]!;
    // Fill bytes, a stuffed zero, TEM, RST0-7, SOI and EOI: not here.
    if (marker === 0xff || marker === 0x00 || marker === 0x01) return false;
    if (marker >= 0xd0 && marker <= 0xd9) return false;
    const length = (input[at + 2]! << 8) | input[at + 3]!;
    if (length < 2 || at + 2 + length > input.length) return false;
    if (marker === 0xc0 || marker === 0xc1) {
      if (components !== -1 || length < 8) return false;
      components = input[at + 9]!;
    } else if (marker >= 0xc2 && marker <= 0xcf && marker !== 0xc4) {
      // Any other frame (progressive, lossless, arithmetic, hierarchical),
      // or a marker that belongs to one of them.
      return false;
    } else if (marker === 0xda) {
      if (components < 1 || input[at + 4] !== components) return false;
      return input.indexOf(JPEG_SCAN_MARKER, at + 2 + length) === -1;
    }
    at += 2 + length;
  }
  return false;
}

/** Whether a JPEG marker segment at `at` (marker `marker`, contents from
 *  at + 4 to `end`) is one the decoder needs: every segment but APP and COM
 *  segments, and of those APP0 (JFIF), APP14 (Adobe colour transform), APP1
 *  holding EXIF (the orientation) and APP2 holding the colour profile. */
function jpegSegmentNeeded(input: Buffer, marker: number, at: number, end: number): boolean {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0 || marker === 0xee) return true;
  const head = (text: string) =>
    end - (at + 4) >= text.length &&
    input.toString('latin1', at + 4, at + 4 + text.length) === text;
  if (marker === 0xe1) return head('Exif\0\0');
  if (marker === 0xe2) return head('ICC_PROFILE\0');
  return false;
}

/** The most segments jpegWithoutUnreadSegments walks before the first scan. */
const JPEG_MAX_SEGMENTS_BEFORE_SCAN = 65_536;

/**
 * The JPEG with the segments before its first scan header that the decoder
 * does not need dropped (jpegSegmentNeeded: other metadata, previews,
 * comments), the rest copied byte for byte: from SOI, every marker exactly
 * where the segment before it ends, every length inside the file, up to the
 * first SOS, then everything from that SOS on unchanged. The input itself
 * when nothing is dropped or that walk does not reach a scan.
 */
function jpegWithoutUnreadSegments(input: Buffer): Buffer {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return input;
  const kept: Buffer[] = [input.subarray(0, 2)];
  let dropped = false;
  let at = 2;
  for (let walked = 0; walked < JPEG_MAX_SEGMENTS_BEFORE_SCAN; walked += 1) {
    if (at + 4 > input.length || input[at] !== 0xff) return input;
    const marker = input[at + 1]!;
    if (marker === 0xff || marker === 0x00 || marker === 0x01) return input;
    if (marker >= 0xd0 && marker <= 0xd9) return input;
    if (marker === 0xda) {
      return dropped ? Buffer.concat([...kept, input.subarray(at)]) : input;
    }
    const length = (input[at + 2]! << 8) | input[at + 3]!;
    const end = at + 2 + length;
    if (length < 2 || end > input.length) return input;
    if (jpegSegmentNeeded(input, marker, at, end)) kept.push(input.subarray(at, end));
    else dropped = true;
    at = end;
  }
  return input;
}

/**
 * The JPEG to hand the decoder, and whether its decode holds the whole
 * picture (heavy): the bytes up to the picture's own end marker as
 * jpegStructure finds it (so a video or a second picture carried after it is
 * not handed on), or the whole file when that walk finds no end, without the
 * segments before its first scan that the decoder does not need
 * (jpegWithoutUnreadSegments). null when the bytes handed on hold more than
 * JPEG_MAX_SCAN_MARKERS SOS markers or more than JPEG_MAX_APP_MARKERS APP1,
 * APP2 and APP13 markers. The markers are counted as byte pairs over exactly
 * the bytes handed on, so whatever way a decoder walks them, it cannot find
 * more. Light only when jpegIsOneFullScan.
 */
export function jpegForDecode(bytes: Uint8Array): { input: Uint8Array; heavy: boolean } | null {
  const { end } = jpegStructure(bytes);
  const input = jpegWithoutUnreadSegments(asBuffer(end !== null ? bytes.subarray(0, end) : bytes));
  if (pairCount(input, JPEG_SCAN_MARKER, JPEG_MAX_SCAN_MARKERS) > JPEG_MAX_SCAN_MARKERS) {
    return null;
  }
  let app = 0;
  for (const pair of JPEG_APP_MARKERS) {
    app += pairCount(input, pair, JPEG_MAX_APP_MARKERS - app);
    if (app > JPEG_MAX_APP_MARKERS) return null;
  }
  return { input, heavy: !jpegIsOneFullScan(input) };
}

// ═══════════════════ WebP ═══════════════════

const WEBP_ANIMATION_FLAG = 0x02;
/** The chunks a still WebP in the extended format may hold after VP8X. */
const WEBP_STILL_CHUNKS = new Set(['ICCP', 'ALPH', 'VP8 ', 'VP8L', 'EXIF', 'XMP ']);

/** The size a VP8 or VP8L chunk whose header is at `at` codes its picture
 *  at, or null when it does not read. */
function webpPictureSize(bytes: Uint8Array, at: number, type: string): Size | null {
  const body = at + 8;
  if (type === 'VP8L') {
    if (body + 5 > bytes.length || bytes[body] !== 0x2f) return null;
    const bits = le32(bytes, body + 1);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  if (body + 10 > bytes.length) return null;
  if (bytes[body + 3] !== 0x9d || bytes[body + 4] !== 0x01 || bytes[body + 5] !== 0x2a) return null;
  const width = le16(bytes, body + 6) & 0x3fff;
  const height = le16(bytes, body + 8) & 0x3fff;
  return width < 1 || height < 1 ? null : { width, height };
}

/** Chunks that refuse a WebP wherever they stand at its top level: an
 *  animation, a second extended header. */
const WEBP_REFUSED_CHUNKS = new Set(['ANIM', 'ANMF', 'VP8X']);

/**
 * The WebP to hand the decoder, when it is one still picture: a RIFF file
 * rebuilt from the chunks the decoder needs, each copied byte for byte. The
 * chunks (at most WEBP_MAX_CHUNKS) must fill the RIFF size the header states
 * exactly, each a printable type and a size, padded to an even length (the
 * last may end unpadded); bytes after that size are not handed on. Either a
 * VP8 or VP8L chunk first (the simple format; any chunk after it is not
 * handed on), or VP8X without the animation flag, then ICCP, ALPH, EXIF and
 * XMP chunks around exactly one VP8 or VP8L chunk, at most one of each, ALPH
 * before the picture. A chunk of any other name is not handed on (libwebp
 * skips such chunks too). An ANIM or ANMF chunk anywhere at the top level,
 * or a second VP8X, refuses the file: ANMF is the only chunk libwebp reads
 * other chunks inside, so the decoder reads no chunk this walk did not read.
 * The picture's own coded size must equal the canvas the first chunk
 * states. null otherwise.
 */
export function webpForDecode(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 20 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') {
    return null;
  }
  const end = 8 + le32(bytes, 4);
  if (end < 20 || end > bytes.length) return null;
  const chunks: Array<{ type: string; at: number; size: number }> = [];
  for (let at = 12; at < end;) {
    if (chunks.length === WEBP_MAX_CHUNKS || at + 8 > end) return null;
    const type = ascii(bytes, at, 4);
    if (!/^[\x20-\x7e]{4}$/.test(type)) return null;
    const size = le32(bytes, at + 4);
    const dataEnd = at + 8 + size;
    if (dataEnd > end) return null;
    chunks.push({ type, at, size });
    at = dataEnd === end ? end : dataEnd + (size & 1);
    if (at > end) return null;
  }
  const [first, ...rest] = chunks;
  if (!first) return null;
  if (rest.some((chunk) => WEBP_REFUSED_CHUNKS.has(chunk.type))) return null;
  const kept = [first];
  let picture: { type: string; at: number } | undefined;
  let canvas: Size | null;
  if (first.type === 'VP8 ' || first.type === 'VP8L') {
    picture = first;
    canvas = webpPictureSize(bytes, first.at, first.type);
  } else if (first.type === 'VP8X') {
    if (first.size < 10) return null;
    if ((bytes[first.at + 8]! & WEBP_ANIMATION_FLAG) !== 0) return null;
    const seen = new Set<string>();
    for (const chunk of rest) {
      if (!WEBP_STILL_CHUNKS.has(chunk.type)) continue;
      if (seen.has(chunk.type)) return null;
      const isPicture = chunk.type === 'VP8 ' || chunk.type === 'VP8L';
      if (isPicture && picture) return null;
      if (chunk.type === 'ALPH' && picture) return null;
      if (isPicture) picture = chunk;
      seen.add(chunk.type);
      kept.push(chunk);
    }
    const flags = first.at + 8;
    canvas = {
      width: 1 + (le16(bytes, flags + 4) | (bytes[flags + 6]! << 16)),
      height: 1 + (le16(bytes, flags + 7) | (bytes[flags + 9]! << 16)),
    };
  } else {
    return null;
  }
  if (!picture || !canvas) return null;
  const coded = webpPictureSize(bytes, picture.at, picture.type);
  if (!coded || coded.width !== canvas.width || coded.height !== canvas.height) return null;
  if (kept.length === chunks.length) return end === bytes.length ? bytes : bytes.subarray(0, end);
  const parts = kept.map(({ at, size }) =>
    Buffer.concat([bytes.subarray(at, at + 8 + size), Buffer.alloc(size & 1)]),
  );
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(4 + parts.reduce((n, part) => n + part.length, 0), 4);
  riff.write('WEBP', 8, 'latin1');
  return Buffer.concat([riff, ...parts]);
}

// ═══════════════════ GIF ═══════════════════

/**
 * The GIF to hand the decoder, cut after its trailer, and the size it decodes
 * at: the larger of the logical screen and the furthest edge of any frame
 * (the decoder grows the picture to fit its frames). Its blocks are walked
 * from the header: the global colour table, then extensions (a label and
 * sub-blocks), image descriptors (their local colour table, the LZW code size
 * and sub-blocks) and the trailer, each inside the file. The file may end
 * after a complete block without a trailer. null for any other block, a
 * block cut short, no frame, or more than GIF_MAX_FRAMES frames.
 */
export function gifForDecode(bytes: Uint8Array): { input: Uint8Array; size: Size } | null {
  const signature = ascii(bytes, 0, 6);
  if ((signature !== 'GIF87a' && signature !== 'GIF89a') || bytes.length < 13) return null;
  let width = le16(bytes, 6);
  let height = le16(bytes, 8);
  const packed = bytes[10]!;
  let at = 13 + ((packed & 0x80) !== 0 ? 3 * 2 ** ((packed & 7) + 1) : 0);
  /** Past the sub-blocks from `from`, or -1 when they run out of the file. */
  const subBlocks = (from: number): number => {
    let i = from;
    for (;;) {
      if (i >= bytes.length) return -1;
      const size = bytes[i]!;
      i += 1 + size;
      if (size === 0) return i;
    }
  };
  let frames = 0;
  while (at < bytes.length) {
    const block = bytes[at]!;
    if (block === 0x3b) {
      if (frames === 0) return null;
      const input = at + 1 === bytes.length ? bytes : bytes.subarray(0, at + 1);
      return { input, size: { width, height } };
    }
    if (block === 0x21) {
      if (at + 2 > bytes.length) return null;
      at = subBlocks(at + 2);
    } else if (block === 0x2c) {
      if (at + 11 > bytes.length) return null;
      frames += 1;
      if (frames > GIF_MAX_FRAMES) return null;
      width = Math.max(width, le16(bytes, at + 1) + le16(bytes, at + 5));
      height = Math.max(height, le16(bytes, at + 3) + le16(bytes, at + 7));
      const local = bytes[at + 9]!;
      at += 10 + ((local & 0x80) !== 0 ? 3 * 2 ** ((local & 7) + 1) : 0);
      // The LZW minimum code size, then the data.
      at = subBlocks(at + 1);
    } else {
      return null;
    }
    if (at === -1) return null;
  }
  return frames > 0 && at === bytes.length ? { input: bytes, size: { width, height } } : null;
}

// ═══════════════════ embedded colour profiles ═══════════════════

/** The tags whose elements lcms builds one processing stage each for
 *  (DToB0-3, BToD0-3, of type multiProcessElements). */
const ICC_ELEMENT_TAGS = new Set(['D2B0', 'D2B1', 'D2B2', 'D2B3', 'B2D0', 'B2D1', 'B2D2', 'B2D3']);

/**
 * Whether sharp may convert a picture's colours from this embedded profile:
 * at most ICC_MAX_BYTES, its tag table read (at least 132 bytes, at most
 * ICC_MAX_TAGS tags, each inside the profile), and no tag that is a DToB or
 * BToD tag or holds multiProcessElements data ('mpet'). Profiles of RGB, CMYK
 * and grey photos, scanners and displays hold none of those.
 */
export function iccProfileIsPlain(profile: Uint8Array): boolean {
  if (profile.length < 132 || profile.length > ICC_MAX_BYTES) return false;
  const view = viewOf(profile);
  const tags = view.getUint32(128);
  if (tags > ICC_MAX_TAGS || 132 + 12 * tags > profile.length) return false;
  for (let i = 0; i < tags; i += 1) {
    const at = 132 + 12 * i;
    const offset = view.getUint32(at + 4);
    const size = view.getUint32(at + 8);
    if (offset + size > profile.length || offset + 4 > profile.length) return false;
    if (ICC_ELEMENT_TAGS.has(ascii(profile, at, 4))) return false;
    if (ascii(profile, offset, 4) === 'mpet') return false;
  }
  return true;
}

// ═══════════════════ AVIF ═══════════════════

/** The boxes an AVIF may hold at its top level: one ftyp (first), one meta,
 *  the media data and free space. A still picture needs nothing else. */
const AVIF_TOP_LEVEL_TYPES = new Set(['ftyp', 'meta', 'mdat', 'free', 'skip']);
/** The boxes meta may hold, and those of them it may hold only one of. */
const AVIF_META_TYPES = new Set([
  'hdlr',
  'dinf',
  'pitm',
  'iloc',
  'iinf',
  'iref',
  'iprp',
  'idat',
  'grpl',
  'free',
  'skip',
]);
const AVIF_META_ONCE = ['hdlr', 'dinf', 'pitm', 'iloc', 'iinf', 'iref', 'iprp', 'idat', 'grpl'];
/** The item types an AVIF may describe: AV1 pictures, grids of them, a
 *  tone map (tmap: the HDR rendering of a picture with a gain map), and EXIF
 *  and other metadata (mime, which holds XMP). */
const AVIF_ITEM_TYPES = new Set(['av01', 'grid', 'tmap', 'Exif', 'mime']);
/** The item types whose extent may be empty: metadata that an editor
 *  removed leaves its item with no bytes. */
const AVIF_MAY_BE_EMPTY = new Set(['Exif', 'mime']);
/** The references between items an AVIF may hold: a grid's cells (dimg), an
 *  alpha or other auxiliary picture (auxl), a thumbnail (thmb), metadata
 *  about an item (cdsc) and premultiplied alpha (prem). */
const AVIF_REFERENCE_TYPES = new Set(['dimg', 'auxl', 'thmb', 'cdsc', 'prem']);
/** The properties an item may be associated with at most once. */
const AVIF_ONE_PER_ITEM = new Set([
  'ispe',
  'av1C',
  'auxC',
  'irot',
  'imir',
  'clap',
  'pixi',
  'pasp',
  'clli',
  'mdcv',
  'cclv',
  'a1op',
  'a1lx',
  'lsel',
]);
/** An item may have two colour descriptions: a profile and coded values. */
const AVIF_MAX_COLR_PER_ITEM = 2;

/** The AV1 OBU types (AV1 specification, section 6.2.2) an item may hold. */
const OBU_SEQUENCE_HEADER = 1;
const OBU_TEMPORAL_DELIMITER = 2;
const OBU_FRAME_HEADER = 3;
const OBU_TILE_GROUP = 4;
const OBU_METADATA = 5;
const OBU_FRAME = 6;
const OBU_PADDING = 15;

interface Av1ObuCounts {
  sequenceHeaders: number;
  temporalDelimiters: number;
  frames: number;
  tileGroups: number;
  metadata: number;
  padding: number;
  /** The largest maximum frame width and height any sequence header among
   *  them states (av1SequenceHeaderMaxFrame); 0 when there is none. */
  maxFrameWidth: number;
  maxFrameHeight: number;
}

/**
 * The maximum frame size an AV1 sequence header OBU's payload (`start` to
 * `end`) states, read field by field as the AV1 specification (section
 * 5.5.1) and libaom read it: the profile, the still-picture flags, then for
 * a full header the timing information, decoder model and every operating
 * point, then the size fields. No frame of the data may be larger than this
 * maximum (AV1 specification, section 6.8.4). null when the fields run past
 * the payload, a reduced header is not a still picture, or a variable-length
 * number has more than AV1_MAX_UVLC_LEADING_ZEROS leading zero bits.
 */
function av1SequenceHeaderMaxFrame(bytes: Uint8Array, start: number, end: number): Size | null {
  let bit = start * 8;
  let overrun = false;
  const read = (n: number): number => {
    if (bit + n > end * 8) {
      overrun = true;
      return 0;
    }
    let value = 0;
    for (let i = 0; i < n; i += 1, bit += 1) {
      value = value * 2 + ((bytes[bit >> 3]! >> (7 - (bit & 7))) & 1);
    }
    return value;
  };
  read(3); // seq_profile
  const stillPicture = read(1);
  const reduced = read(1);
  if (reduced) {
    if (!stillPicture) return null;
    read(5); // seq_level_idx[0]
  } else {
    let decoderModel = 0;
    let delayLength = 0;
    if (read(1)) {
      // timing_info: num_units_in_display_tick, time_scale, then
      // num_ticks_per_picture_minus_1 (uvlc) when equal_picture_interval.
      read(32);
      read(32);
      if (read(1)) {
        let zeros = 0;
        while (read(1) === 0) {
          zeros += 1;
          if (zeros > AV1_MAX_UVLC_LEADING_ZEROS || overrun) return null;
        }
        read(zeros);
      }
      decoderModel = read(1);
      if (decoderModel) {
        // decoder_model_info: buffer_delay_length_minus_1,
        // num_units_in_decoding_tick, two more lengths.
        delayLength = read(5) + 1;
        read(32);
        read(5);
        read(5);
      }
    }
    const displayDelay = read(1);
    const operatingPoints = read(5) + 1;
    for (let i = 0; i < operatingPoints && !overrun; i += 1) {
      read(12); // operating_point_idc
      if (read(5) > 7) read(1); // seq_level_idx, then seq_tier
      if (decoderModel && read(1)) {
        read(delayLength);
        read(delayLength);
        read(1);
      }
      if (displayDelay && read(1)) read(4);
    }
  }
  const widthBits = read(4) + 1;
  const heightBits = read(4) + 1;
  const width = read(widthBits) + 1;
  const height = read(heightBits) + 1;
  return overrun ? null : { width, height };
}

/**
 * The OBUs that exactly fill `start` to `end`, counted by type, or null when
 * they do not read or hold more than an AVIF still picture needs: at most one
 * sequence header and one temporal delimiter, at most one frame (OBU_FRAME or
 * OBU_FRAME_HEADER, none when `frames` is false), tile groups only after it,
 * and at most AV1_MAX_TILE_GROUPS tile groups, AV1_MAX_METADATA_OBUS metadata
 * and AV1_MAX_PADDING_OBUS padding OBUs. Any other type (a redundant frame
 * header, a tile list, a reserved type) is refused. Each OBU is a header byte
 * (forbidden bit 0), an extension byte when its flag is set, and its size as
 * leb128 of at most 8 bytes when its flag is set; without one it runs to
 * `end`. Each sequence header must read (av1SequenceHeaderMaxFrame), and the
 * counts hold the largest maximum frame size they state. The walk stops at
 * the first count over its limit, so its cost is bounded by the limits.
 */
function av1Obus(
  bytes: Uint8Array,
  start: number,
  end: number,
  frames: boolean,
): Av1ObuCounts | null {
  const n: Av1ObuCounts = {
    sequenceHeaders: 0,
    temporalDelimiters: 0,
    frames: 0,
    tileGroups: 0,
    metadata: 0,
    padding: 0,
    maxFrameWidth: 0,
    maxFrameHeight: 0,
  };
  for (let at = start; at < end;) {
    const header = bytes[at]!;
    if ((header & 0x80) !== 0) return null;
    const type = (header >> 3) & 0x0f;
    let payload = at + 1 + ((header >> 2) & 1);
    if (payload > end) return null;
    let size = end - payload;
    if ((header & 0x02) !== 0) {
      size = 0;
      for (let i = 0; ; i += 1) {
        if (i === 8 || payload >= end) return null;
        const byte = bytes[payload]!;
        payload += 1;
        size += (byte & 0x7f) * 2 ** (7 * i);
        if ((byte & 0x80) === 0) break;
      }
      if (size > end - payload) return null;
    }
    switch (type) {
      case OBU_SEQUENCE_HEADER: {
        n.sequenceHeaders += 1;
        const max = av1SequenceHeaderMaxFrame(bytes, payload, payload + size);
        if (!max) return null;
        n.maxFrameWidth = Math.max(n.maxFrameWidth, max.width);
        n.maxFrameHeight = Math.max(n.maxFrameHeight, max.height);
        break;
      }
      case OBU_TEMPORAL_DELIMITER:
        n.temporalDelimiters += 1;
        break;
      case OBU_FRAME_HEADER:
      case OBU_FRAME:
        n.frames += 1;
        break;
      case OBU_TILE_GROUP:
        if (n.frames === 0) return null;
        n.tileGroups += 1;
        break;
      case OBU_METADATA:
        n.metadata += 1;
        break;
      case OBU_PADDING:
        n.padding += 1;
        break;
      default:
        return null;
    }
    if (
      n.sequenceHeaders > 1 ||
      n.temporalDelimiters > (frames ? 1 : 0) ||
      n.frames > (frames ? 1 : 0) ||
      n.tileGroups > AV1_MAX_TILE_GROUPS ||
      n.metadata > AV1_MAX_METADATA_OBUS ||
      n.padding > AV1_MAX_PADDING_OBUS
    ) {
      return null;
    }
    at = payload + size;
  }
  return n;
}

interface AvifItem {
  id: number;
  type: string;
  /** The item's one extent. */
  data: { start: number; end: number } | null;
  /** Its properties, in its ipma entry's order. */
  properties: IsoBox[];
  /** Whether an ipma entry names it. */
  associated: boolean;
}

/** Whether a mime item's entry, from its item name at `at`, states no
 *  content encoding, or 'identity': metadata is read only as it is stored. */
function mimeItemUncompressed(bytes: Uint8Array, at: number, end: number): boolean {
  const contentType = nextZero(bytes, at, end) + 1;
  const encoding = nextZero(bytes, contentType, end) + 1;
  if (encoding >= end) return true;
  const encodingEnd = nextZero(bytes, encoding, end);
  if (encodingEnd - encoding > 16) return false;
  const text = ascii(bytes, encoding, encodingEnd - encoding);
  return text === '' || text === 'identity';
}

/** Every item iinf describes, by id: exactly as many infe entries (version 2
 *  or 3, which state an item type) as iinf's count, at most
 *  AVIF_DECODE_MAX_ITEMS, one per id, each of a type in AVIF_ITEM_TYPES (a
 *  mime item uncompressed). null otherwise. */
function avifItems(bytes: Uint8Array, inMeta: IsoBox[]): Map<number, AvifItem> | null {
  const iinf = onlyBox(inMeta, 'iinf');
  if (!iinf) return null;
  const header = fieldReader(bytes, iinf.body, iinf.end);
  const version = header.read(1);
  if (version === null || !header.skip(3)) return null;
  const count = header.read(version === 0 ? 2 : 4);
  if (count === null || count > AVIF_DECODE_MAX_ITEMS) return null;
  const entries = isoBoxes(bytes, header.at, iinf.end, AVIF_DECODE_MAX_ITEMS);
  if (!entries || entries.length !== count) return null;
  const items = new Map<number, AvifItem>();
  for (const infe of entries) {
    if (infe.type !== 'infe') return null;
    const entry = fieldReader(bytes, infe.body, infe.end);
    const infeVersion = entry.read(1);
    if ((infeVersion !== 2 && infeVersion !== 3) || !entry.skip(3)) return null;
    const id = entry.read(infeVersion === 2 ? 2 : 4);
    if (id === null || items.has(id) || !entry.skip(2) || entry.at + 4 > infe.end) return null;
    const type = ascii(bytes, entry.at, 4);
    if (!AVIF_ITEM_TYPES.has(type)) return null;
    if (type === 'mime' && !mimeItemUncompressed(bytes, entry.at + 4, infe.end)) return null;
    items.set(id, { id, type, data: null, properties: [], associated: false });
  }
  return items;
}

/**
 * Sets each item's data from iloc: exactly one entry for each item and none
 * for anything else, each in this file (data reference 0), in the file or in
 * idat (construction method 0 or 1), as exactly one extent inside the file or
 * idat, of at least one byte but for an Exif or mime item. No two extents
 * share a byte, but that two coded items (av01) may have the very same extent
 * (libavif stores two cells that encode to the same bytes once) and a grid's
 * descriptor may share its bytes (libavif writes one descriptor for a colour
 * grid and its alpha grid). false otherwise. One pass.
 */
function avifItemData(bytes: Uint8Array, inMeta: IsoBox[], items: Map<number, AvifItem>): boolean {
  const iloc = onlyBox(inMeta, 'iloc');
  if (!iloc) return false;
  const r = fieldReader(bytes, iloc.body, iloc.end);
  const version = r.read(1);
  if (version === null || version > 2 || !r.skip(3)) return false;
  const sizes = r.read(2);
  if (sizes === null) return false;
  const offsetSize = sizes >> 12;
  const lengthSize = (sizes >> 8) & 0xf;
  const baseSize = (sizes >> 4) & 0xf;
  const indexSize = version > 0 ? sizes & 0xf : 0;
  if (![offsetSize, lengthSize, baseSize, indexSize].every((n) => n === 0 || n === 4 || n === 8)) {
    return false;
  }
  const idSize = version < 2 ? 2 : 4;
  const count = r.read(idSize);
  if (count === null || count !== items.size) return false;
  const idat = inMeta.find((b) => b.type === 'idat');
  const spans: Array<{ start: number; end: number; coded: boolean }> = [];
  for (let i = 0; i < count; i += 1) {
    const id = r.read(idSize);
    // 12 reserved bits, then the construction method.
    const method = version > 0 ? r.read(2) : 0;
    const dataReference = r.read(2);
    const base = r.read(baseSize);
    const extents = r.read(2);
    if (id === null || method === null || dataReference === null || base === null) return false;
    const item = items.get(id);
    if (!item || item.data || extents !== 1 || dataReference !== 0) return false;
    if (!r.skip(indexSize)) return false;
    const offset = r.read(offsetSize);
    const length = r.read(lengthSize);
    if (offset === null || length === null) return false;
    if (length === 0 && !AVIF_MAY_BE_EMPTY.has(item.type)) return false;
    let start: number;
    let end: number;
    if (method === 0) {
      start = base + offset;
      end = bytes.length;
    } else if (method === 1 && idat) {
      start = idat.body + base + offset;
      end = idat.end;
    } else {
      return false;
    }
    if (start + length > end) return false;
    item.data = { start, end: start + length };
    if (item.type !== 'grid' && length > 0) {
      spans.push({ ...item.data, coded: item.type === 'av01' });
    }
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < spans.length; i += 1) {
    const [before, span] = [spans[i - 1]!, spans[i]!];
    if (span.start >= before.end) continue;
    const same = span.start === before.start && span.end === before.end;
    if (!same || !span.coded || !before.coded) return false;
  }
  return true;
}

/**
 * The properties in ipco, after giving each item those its ipma entry names:
 * iprp holds one ipco and ipma boxes only, every av1C is at most
 * AVIF_MAX_AV1C_BYTES, each ipma (version 0 or 1) is read to its end, there
 * is at most one entry per item across them and none for anything else, an
 * entry names at most AVIF_MAX_PROPERTIES_PER_ITEM properties, each one in
 * ipco (index 0 names none), and an item has at most one of each property in
 * AVIF_ONE_PER_ITEM and at most two colr. null otherwise.
 */
function avifItemProperties(
  bytes: Uint8Array,
  inMeta: IsoBox[],
  items: Map<number, AvifItem>,
): IsoBox[] | null {
  const iprp = onlyBox(inMeta, 'iprp');
  const inIprp = iprp && isoBoxes(bytes, iprp.body, iprp.end, AVIF_MAX_BOXES_INSIDE);
  if (!inIprp || !inIprp.every((b) => b.type === 'ipco' || b.type === 'ipma')) return null;
  const ipco = onlyBox(inIprp, 'ipco');
  const properties = ipco && isoBoxes(bytes, ipco.body, ipco.end, AVIF_MAX_BOXES_INSIDE);
  if (!properties) return null;
  if (properties.some((p) => p.type === 'av1C' && p.end - p.body > AVIF_MAX_AV1C_BYTES)) {
    return null;
  }
  let entries = 0;
  for (const ipma of inIprp.filter((b) => b.type === 'ipma')) {
    const r = fieldReader(bytes, ipma.body, ipma.end);
    const version = r.read(1);
    // The low byte of the 24 flag bits.
    const flags = r.skip(2) ? r.read(1) : null;
    const count = r.read(4);
    if (version === null || version > 1 || flags === null || count === null) return null;
    entries += count;
    if (entries > AVIF_DECODE_MAX_ITEMS) return null;
    const wideIndex = (flags & 1) === 1;
    for (let i = 0; i < count; i += 1) {
      const id = r.read(version < 1 ? 2 : 4);
      const associations = r.read(1);
      if (id === null || associations === null) return null;
      const item = items.get(id);
      if (!item || item.associated || associations > AVIF_MAX_PROPERTIES_PER_ITEM) return null;
      item.associated = true;
      for (let j = 0; j < associations; j += 1) {
        const association = r.read(wideIndex ? 2 : 1);
        if (association === null) return null;
        const index = association & (wideIndex ? 0x7fff : 0x7f);
        if (index === 0) continue;
        const property = properties[index - 1];
        if (!property) return null;
        item.properties.push(property);
      }
      const counts = new Map<string, number>();
      for (const p of item.properties) counts.set(p.type, (counts.get(p.type) ?? 0) + 1);
      for (const [type, n] of counts) {
        if (AVIF_ONE_PER_ITEM.has(type) && n > 1) return null;
        if (type === 'colr' && n > AVIF_MAX_COLR_PER_ITEM) return null;
      }
    }
    if (r.at !== ipma.end) return null;
  }
  return properties;
}

interface AvifReference {
  type: string;
  from: number;
  to: number[];
}

/**
 * iref's references (version 0 or 1, each box read to its end), each of a
 * type in AVIF_REFERENCE_TYPES, from an item iinf describes to at least one
 * and at most as many items as there are, each named once in the box and
 * none of them the source; at most AVIF_MAX_REFERENCE_IDS ids in all, read no
 * further than that. [] with no iref, null when it does not read so.
 */
function avifReferences(
  bytes: Uint8Array,
  inMeta: IsoBox[],
  items: Map<number, AvifItem>,
): AvifReference[] | null {
  const iref = inMeta.find((b) => b.type === 'iref');
  if (!iref) return [];
  const r = fieldReader(bytes, iref.body, iref.end);
  const version = r.read(1);
  if (version === null || version > 1 || !r.skip(3)) return null;
  const boxes = isoBoxes(bytes, r.at, iref.end, AVIF_DECODE_MAX_ITEMS);
  if (!boxes) return null;
  const idSize = version === 0 ? 2 : 4;
  const references: AvifReference[] = [];
  let ids = 0;
  for (const ref of boxes) {
    if (!AVIF_REFERENCE_TYPES.has(ref.type)) return null;
    const kr = fieldReader(bytes, ref.body, ref.end);
    const from = kr.read(idSize);
    const count = kr.read(2);
    if (from === null || count === null || !items.has(from)) return null;
    if (count < 1 || count > items.size) return null;
    ids += count;
    if (ids > AVIF_MAX_REFERENCE_IDS) return null;
    const to: number[] = [];
    const named = new Set<number>();
    for (let i = 0; i < count; i += 1) {
      const id = kr.read(idSize);
      if (id === null || !items.has(id) || id === from || named.has(id)) return null;
      named.add(id);
      to.push(id);
    }
    if (kr.at !== ref.end) return null;
    references.push({ type: ref.type, from, to });
  }
  return references;
}

/** The one property of `type` among `item`'s, or null. */
function propertyOf(item: AvifItem, type: string): IsoBox | null {
  return item.properties.find((p) => p.type === type) ?? null;
}

/**
 * Whether grpl (when meta holds one) holds exactly one group, an alternatives
 * group (altr: version 0, a group id, a count and that many ids, read to its
 * end) of items iinf describes: the tone map and its base picture, as libavif
 * writes one for a picture with a gain map.
 */
function avifGroupsRead(
  bytes: Uint8Array,
  inMeta: IsoBox[],
  items: Map<number, AvifItem>,
): boolean {
  const grpl = inMeta.find((b) => b.type === 'grpl');
  if (!grpl) return true;
  const groups = isoBoxes(bytes, grpl.body, grpl.end, AVIF_MAX_BOXES_INSIDE);
  if (!groups || groups.length !== 1 || groups[0]!.type !== 'altr') return false;
  const r = fieldReader(bytes, groups[0]!.body, groups[0]!.end);
  const version = r.read(1);
  if (version !== 0 || !r.skip(3) || r.read(4) === null) return false;
  const count = r.read(4);
  if (count === null || count > items.size) return false;
  for (let i = 0; i < count; i += 1) {
    const id = r.read(4);
    if (id === null || !items.has(id)) return false;
  }
  return r.at === groups[0]!.end;
}

/**
 * Whether decoding an item can lead back to it, in the order libheif decodes
 * them: a derived item (grid, tone map) needs the items its dimg names, and a
 * picture needs its auxiliary items (the source of an auxl naming it). The
 * references are bounded (avifReferences) before this runs, and each edge is
 * visited once, so the walk costs at most AVIF_MAX_REFERENCE_IDS steps.
 */
function avifReferencesRing(references: AvifReference[]): boolean {
  const next = new Map<number, number[]>();
  const needs = (from: number, to: number) => {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  for (const ref of references) {
    if (ref.type === 'dimg') for (const to of ref.to) needs(ref.from, to);
    if (ref.type === 'auxl') for (const picture of ref.to) needs(picture, ref.from);
  }
  const done = new Set<number>();
  const onPath = new Set<number>();
  const visit = (id: number): boolean => {
    if (onPath.has(id)) return true;
    if (done.has(id)) return false;
    onPath.add(id);
    for (const to of next.get(id) ?? []) if (visit(to)) return true;
    onPath.delete(id);
    done.add(id);
    return false;
  };
  return [...next.keys()].some(visit);
}

/** The grid descriptor (ImageGrid: version 0, flags, rows and columns less
 *  one, then the output width and height in 16 bits, or 32 when flags bit 0
 *  is set), read to its end; null when it does not read so. */
function avifGridLayout(
  bytes: Uint8Array,
  data: { start: number; end: number },
): (Size & { rows: number; columns: number }) | null {
  const r = fieldReader(bytes, data.start, data.end);
  const version = r.read(1);
  const flags = r.read(1);
  const rows = r.read(1);
  const columns = r.read(1);
  if (version !== 0 || flags === null || rows === null || columns === null) return null;
  const size = (flags & 1) === 1 ? 4 : 2;
  const width = r.read(size);
  const height = r.read(size);
  if (!width || !height || r.at !== data.end) return null;
  return { width, height, rows: rows + 1, columns: columns + 1 };
}

function larger(a: Size | null, b: Size): Size {
  return a && a.width * a.height >= b.width * b.height ? a : b;
}

/**
 * The largest size libheif may decode any item of an AVIF at, when the file
 * is a still picture whose cost the rules below bound; null otherwise.
 *
 * The size is the largest ispe property in meta > iprp > ipco (each must
 * read), and each grid's output size: libheif decodes a coded item at its
 * ispe, then applies a crop (clap), while sharp's pixel limit compares
 * against the size after the crop; and it makes a grid at the size the grid's
 * data states before it reads a cell. The AV1 data itself must not allow a
 * frame larger than the ispe: every sequence header of a coded item, in its
 * data and in its av1C, states a maximum frame size no larger than its ispe.
 *
 * The boxes read must be the ones libheif decodes, and every coded item it
 * may decode must be bounded:
 *   - the top level holds one ftyp (first) and one meta (version 0), and
 *     otherwise only mdat, free and skip boxes;
 *   - meta holds only the boxes a still picture needs, at most one of each
 *     but free and skip, a pitm, an hdlr whose handler is 'pict', and a grpl
 *     only of one alternatives group;
 *   - the items are at most AVIF_DECODE_MAX_ITEMS of AVIF_ITEM_TYPES, the
 *     primary item a coded picture (av01) or a grid; each has exactly one
 *     extent, extents sharing no byte but where two coded items have the very
 *     same one; and their properties are bounded;
 *   - every coded item has its own ispe and one av1C: the ispe pixels of all
 *     coded items sum to at most AVIF_MAX_TOTAL_CODED_PIXELS; the av1C's
 *     configuration OBUs hold no frame, and the item's data exactly one, each
 *     av1C walked once however many items share it; no sequence header allows
 *     a frame larger than the item's ispe;
 *   - a grid (at most two: a picture and its alpha) has its own ispe, data of
 *     version 0 read to its end stating an output no larger than its ispe,
 *     exactly one dimg reference naming rows x columns cells, each a coded
 *     item, named once, the same size, in no other grid, their pixels summed
 *     at most AVIF_GRID_MAX_CELL_PIXELS;
 *   - a tone map (at most one, never the primary item) has exactly one dimg
 *     reference, naming the primary item and then one other coded item (the
 *     gain map), and is named by no reference;
 *   - references are bounded in number before anything else is read from
 *     them (avifReferences); dimg only from a grid or the tone map; auxl names
 *     one item, from a coded item or grid with one auxC to another, each item
 *     the auxiliary of at most one and having at most one, an auxiliary item
 *     having none of its own and being no grid cell; thmb, cdsc and prem each
 *     name one item; and decoding no item leads back to it.
 *
 * null as well when the boxes do not fill their parents or are too many.
 */
export function avifStillPictureSize(bytes: Uint8Array): Size | null {
  const top = isoBoxes(bytes, 0, bytes.length, AVIF_MAX_TOP_LEVEL_BOXES);
  if (!top || top[0]?.type !== 'ftyp' || !top.every((b) => AVIF_TOP_LEVEL_TYPES.has(b.type))) {
    return null;
  }
  const meta = onlyBox(top, 'meta');
  if (!onlyBox(top, 'ftyp') || !meta || meta.end - meta.body < 4 || bytes[meta.body] !== 0) {
    return null;
  }
  const inMeta = isoBoxes(bytes, meta.body + 4, meta.end, AVIF_MAX_BOXES_INSIDE);
  if (!inMeta || !inMeta.every((b) => AVIF_META_TYPES.has(b.type))) return null;
  if (!atMostOneOf(inMeta, AVIF_META_ONCE)) return null;
  const hdlr = onlyBox(inMeta, 'hdlr');
  if (!hdlr || hdlr.end - hdlr.body < 12 || ascii(bytes, hdlr.body + 8, 4) !== 'pict') return null;
  const pitm = onlyBox(inMeta, 'pitm');
  if (!pitm) return null;
  const pr = fieldReader(bytes, pitm.body, pitm.end);
  const pitmVersion = pr.read(1);
  const primaryId = pitmVersion !== null && pr.skip(3) ? pr.read(pitmVersion === 0 ? 2 : 4) : null;

  const items = avifItems(bytes, inMeta);
  if (!items || primaryId === null) return null;
  const primary = items.get(primaryId);
  if (!primary || (primary.type !== 'av01' && primary.type !== 'grid')) return null;
  if (!avifItemData(bytes, inMeta, items)) return null;
  if (!avifGroupsRead(bytes, inMeta, items)) return null;
  const properties = avifItemProperties(bytes, inMeta, items);
  if (!properties) return null;
  // Bounded before any other reading of them.
  const references = avifReferences(bytes, inMeta, items);
  if (!references) return null;

  let largest: Size | null = null;
  for (const ispe of properties.filter((b) => b.type === 'ispe')) {
    const size = ispeSize(bytes, ispe);
    if (!size) return null;
    largest = larger(largest, size);
  }

  const sizes = new Map<number, Size>();
  const configRead = new Map<IsoBox, Av1ObuCounts | null>();
  let codedPixels = 0;
  for (const item of items.values()) {
    if (item.type !== 'av01') continue;
    const ispe = propertyOf(item, 'ispe');
    const size = ispe && ispeSize(bytes, ispe);
    const av1C = propertyOf(item, 'av1C');
    if (!size || !av1C || av1C.end - av1C.body < 4 || !item.data) return null;
    codedPixels += size.width * size.height;
    if (codedPixels > AVIF_MAX_TOTAL_CODED_PIXELS) return null;
    let config = configRead.get(av1C);
    if (config === undefined) {
      config = av1Obus(bytes, av1C.body + 4, av1C.end, false);
      configRead.set(av1C, config);
    }
    const data = config && av1Obus(bytes, item.data.start, item.data.end, true);
    if (!config || data?.frames !== 1) return null;
    const frameWidth = Math.max(config.maxFrameWidth, data.maxFrameWidth);
    const frameHeight = Math.max(config.maxFrameHeight, data.maxFrameHeight);
    if (frameWidth > size.width || frameHeight > size.height) return null;
    sizes.set(item.id, size);
  }

  const toneMaps = [...items.values()].filter((i) => i.type === 'tmap');
  if (toneMaps.length > 1) return null;
  const cellsOf = new Map<number, number[]>();
  const cells = new Set<number>();
  const auxiliaries = new Set<number>();
  const withAuxiliary = new Set<number>();
  let toneMapped = false;
  for (const ref of references) {
    const source = items.get(ref.from)!;
    if (ref.to.some((id) => items.get(id)!.type === 'tmap')) return null;
    if (source.type === 'tmap') {
      if (ref.type !== 'dimg') return null;
      // The base picture, then the gain map.
      const [base, gainMap] = ref.to;
      if (toneMapped || ref.to.length !== 2 || base !== primaryId) return null;
      if (gainMap === primaryId || items.get(gainMap!)!.type !== 'av01') return null;
      toneMapped = true;
    } else if (ref.type === 'dimg') {
      if (source.type !== 'grid' || cellsOf.has(ref.from)) return null;
      for (const cell of ref.to) {
        if (cells.has(cell)) return null;
        cells.add(cell);
      }
      cellsOf.set(ref.from, ref.to);
    } else if (ref.type === 'auxl') {
      if (ref.to.length !== 1) return null;
      const target = items.get(ref.to[0]!)!;
      const pictures = [source, target].every((i) => i.type === 'av01' || i.type === 'grid');
      if (!pictures || !propertyOf(source, 'auxC')) return null;
      if (auxiliaries.has(source.id) || withAuxiliary.has(target.id)) return null;
      auxiliaries.add(source.id);
      withAuxiliary.add(target.id);
    } else if (ref.to.length !== 1) {
      return null;
    }
  }
  if (toneMaps.length !== (toneMapped ? 1 : 0)) return null;
  for (const id of auxiliaries) {
    if (withAuxiliary.has(id) || cells.has(id)) return null;
  }
  if (avifReferencesRing(references)) return null;

  const grids = [...items.values()].filter((i) => i.type === 'grid');
  if (grids.length > 2) return null;
  for (const grid of grids) {
    const ispe = propertyOf(grid, 'ispe');
    const own = ispe && ispeSize(bytes, ispe);
    const layout = grid.data && avifGridLayout(bytes, grid.data);
    if (!own || !layout) return null;
    if (layout.width > own.width || layout.height > own.height) return null;
    const cellIds = cellsOf.get(grid.id);
    if (!cellIds || cellIds.length !== layout.rows * layout.columns) return null;
    const first = sizes.get(cellIds[0]!);
    let cellPixels = 0;
    for (const id of cellIds) {
      const size = sizes.get(id);
      if (!size || !first || size.width !== first.width || size.height !== first.height) {
        return null;
      }
      cellPixels += size.width * size.height;
    }
    if (cellPixels > AVIF_GRID_MAX_CELL_PIXELS) return null;
    largest = larger(largest, layout);
  }
  return largest;
}
