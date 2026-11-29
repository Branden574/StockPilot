import 'server-only';

import { promisify } from 'node:util';
import { inflate } from 'node:zlib';

import type { Sharp } from 'sharp';

import { sniffImage } from '@/lib/image-signature';
import { avifCodedSize, scanDataEnd, webpCanvasSize } from '@/lib/image-structure';

/** The AVIF box limits, read by the box reader both decoders share (lib/image-structure.ts). */
export {
  AVIF_MAX_BOXES_INSIDE,
  AVIF_MAX_ITEMS,
  AVIF_MAX_TOP_LEVEL_BOXES,
} from '@/lib/image-structure';

/**
 * The one capped image decoder for stored photos and logos (S45): the PDF
 * image prefetch (photos, covers and logos), the Items and Books export, and
 * the thumbnail backfill. With lib/image-reencode.ts it is the only code that
 * loads sharp (lib/sharp-input-limits.guard.test.ts).
 *
 * The bytes come from members: an item's photo, its cover URL, an
 * organization's logo. So nothing reaches sharp, and nothing reaches react-pdf
 * unchanged, on the strength of a few leading bytes:
 *
 *   - readImageHeader reads the format from the bytes (PNG, JPEG, WebP, GIF or
 *     AVIF, nothing else: no SVG, TIFF, HEIC or BMP) and the size, at fixed
 *     offsets or by a bounded walk. For AVIF that is the largest size an item
 *     is coded at (its ispe) or a grid's data states, not the size after a
 *     crop: libheif decodes those sizes, while sharp's own pixel limit sees
 *     the cropped one (avifCodedSize).
 *   - withCappedImage refuses, before sharp is called, a format the caller
 *     does not read, any other bytes, and a size over the format's cap
 *     (DECODE_MAX_INPUT_PIXELS); then it opens sharp with that cap (which
 *     libvips checks from the header as well), the EXIF orientation applied,
 *     and a time limit, libvips' operation cache off (loadSharp). Decodes
 *     that hold the whole image in memory before any resize (AVIF, GIF,
 *     interlaced PNG, progressive and other non-baseline JPEG) run one at a
 *     time in each process.
 *   - pngPassesUnchanged and jpegPassesUnchanged are the only way PNG or JPEG
 *     bytes reach react-pdf as they are. react-pdf and pdfkit read a PNG's
 *     chunks and a JPEG's segments themselves and take the lengths and sizes
 *     in them as given, so these checks walk the same structure first, with
 *     size and byte limits: png-js walks a PNG's chunks as the check does,
 *     and every row starts with a filter type png-js knows (it throws on any
 *     other inside zlib's callback, where nothing can catch it), and a JPEG
 *     holds only segments jay-peg reads at their stated length, few enough to
 *     parse in well under a millisecond. Bytes that fail are re-made by sharp
 *     instead.
 */

export type ImageKind = 'png' | 'jpeg' | 'webp' | 'gif' | 'avif';

/**
 * The most pixels one decode may hold, by format. JPEG and WebP shrink while
 * loading when a resize follows; AVIF and GIF are decoded at full size first
 * (about 0.6 GB at 4096 x 4096 for AVIF), so they get less. 50 million is the
 * limit lib/image-reencode.ts measured for uploads (a 48 MP phone photo fits).
 */
export const DECODE_MAX_INPUT_PIXELS: Readonly<Record<ImageKind, number>> = Object.freeze({
  png: 50_000_000,
  jpeg: 50_000_000,
  webp: 50_000_000,
  gif: 4096 * 4096,
  avif: 4096 * 4096,
});

/** sharp's own time limit for one decode. A decode at the caps takes under a
 *  second, so only a file that cannot be read in time meets it, and it cannot
 *  hold the one-at-a-time slot for longer. */
export const DECODE_TIMEOUT_SECONDS = 20;

/** libvips' HEIF loader reads an ftyp box of at most this many bytes. A box
 *  that small starts with 00 00, which no other loader claims. */
const AVIF_FTYP_MAX_BYTES = 2048;


/** A refusal by the decoder's own checks, before sharp is called. */
export class DecodeRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeRefused';
  }
}

export interface ImageHeader {
  kind: ImageKind;
  /** The size the decoder holds: for AVIF, the largest coded size of any of
   *  its items, before a crop. */
  width: number;
  height: number;
  /** Decoded at full size before any resize: runs one at a time. */
  heavy: boolean;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Valid bit depths, and channels, by PNG colour type. */
const PNG_BIT_DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const PNG_CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** A PNG row's first byte names its filter: None, Sub, Up, Average, Paeth. */
const PNG_LAST_FILTER_TYPE = 4;

const INT31_MAX = 0x7fffffff;

/** The longest tEXt chunk a PNG may hold to reach react-pdf as it is. png-js
 *  hands a tEXt chunk's bytes to String.fromCharCode as one argument each,
 *  which throws past about 110,000 (Node 22), and react-pdf then draws
 *  nothing; sharp re-makes the file without it. */
const PNG_MAX_TEXT_CHUNK_BYTES = 64 * 1024;

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The `length` bytes at `start` as Latin-1, or '' past the end. */
function ascii(bytes: Uint8Array, start: number, length: number): string {
  if (start + length > bytes.length) return '';
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

interface PngIhdr {
  width: number;
  height: number;
  bitDepth: number;
  colourType: number;
  interlaced: boolean;
}

/** The PNG signature, then a first chunk that is IHDR of 13 bytes with valid
 *  fields: width and height 1 to 2^31-1, a bit depth valid for the colour
 *  type, compression and filter 0, interlace 0 or 1. */
function readPngIhdr(bytes: Uint8Array): PngIhdr | null {
  if (bytes.length < 33 || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return null;
  const view = viewOf(bytes);
  if (view.getUint32(8) !== 13 || ascii(bytes, 12, 4) !== 'IHDR') return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const bitDepth = bytes[24]!;
  const colourType = bytes[25]!;
  const interlace = bytes[28]!;
  if (width < 1 || height < 1 || width > INT31_MAX || height > INT31_MAX) return null;
  if (!PNG_BIT_DEPTHS[colourType]?.includes(bitDepth)) return null;
  if (bytes[26] !== 0 || bytes[27] !== 0 || interlace > 1) return null;
  return { width, height, bitDepth, colourType, interlaced: interlace === 1 };
}

function isFrameMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

interface JpegFrame {
  marker: number;
  width: number;
  height: number;
  components: number;
}

/**
 * A JPEG's frame header by a strict walk from SOI: every marker exactly where
 * the previous segment ends (no fill bytes), every length at least 2 and
 * inside the file, and a frame (SOF) before any scan, restart or end marker.
 * null when the walk does not get there.
 */
function strictJpegFrame(bytes: Uint8Array): JpegFrame | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  for (;;) {
    if (at + 4 > bytes.length || bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff || marker === 0x00 || marker === 0x01) return null;
    // RST0-7, SOI, EOI and SOS before a frame.
    if (marker >= 0xd0 && marker <= 0xda) return null;
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    if (length < 2 || at + 2 + length > bytes.length) return null;
    if (isFrameMarker(marker)) {
      if (length < 8) return null;
      return {
        marker,
        height: (bytes[at + 5]! << 8) | bytes[at + 6]!,
        width: (bytes[at + 7]! << 8) | bytes[at + 8]!,
        components: bytes[at + 9]!,
      };
    }
    at += 2 + length;
  }
}

function pngHeader(bytes: Uint8Array): ImageHeader | null {
  const ihdr = readPngIhdr(bytes);
  if (!ihdr) return null;
  return { kind: 'png', width: ihdr.width, height: ihdr.height, heavy: ihdr.interlaced };
}

/** The size from the upload sniffer's frame walk; light only for a baseline
 *  or extended sequential frame (SOF0, SOF1) found by the strict walk. */
function jpegHeader(bytes: Uint8Array): ImageHeader | null {
  const sniffed = sniffImage(bytes);
  if (sniffed?.kind !== 'jpeg' || sniffed.width === null || sniffed.height === null) return null;
  const frame = strictJpegFrame(bytes);
  const light = frame !== null && (frame.marker === 0xc0 || frame.marker === 0xc1);
  return { kind: 'jpeg', width: sniffed.width, height: sniffed.height, heavy: !light };
}

/** The canvas of the first chunk: VP8X, VP8L or VP8 (lib/image-structure.ts
 *  webpCanvasSize, the same read the upload check makes). */
function webpHeader(bytes: Uint8Array): ImageHeader | null {
  const size = webpCanvasSize(bytes);
  if (!size) return null;
  return { kind: 'webp', width: size.width, height: size.height, heavy: false };
}

/** The logical screen size (6-9, little-endian). */
function gifHeader(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length < 13) return null;
  const view = viewOf(bytes);
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  if (width < 1 || height < 1) return null;
  return { kind: 'gif', width, height, heavy: true };
}


/** An ftyp box the upload sniffer calls AVIF, of 16 to AVIF_FTYP_MAX_BYTES
 *  bytes, a multiple of 4, inside the buffer, and the largest coded size of
 *  its items (avifCodedSize). */
function avifHeader(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length < 16) return null;
  const box = viewOf(bytes).getUint32(0);
  if (box < 16 || box > AVIF_FTYP_MAX_BYTES || box % 4 !== 0 || box > bytes.length) return null;
  if (sniffImage(bytes)?.kind !== 'avif') return null;
  const coded = avifCodedSize(bytes);
  if (!coded) return null;
  return { kind: 'avif', width: coded.width, height: coded.height, heavy: true };
}

/** Whether the bytes start with the PNG signature: readImageHeader reads
 *  them as a PNG or not at all. */
export function hasPngSignature(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

/**
 * The format, the size when the header states it, and whether the decode is
 * heavy, from the leading bytes. null for anything but PNG, JPEG, WebP, GIF
 * and AVIF, and for a header that does not read cleanly.
 */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  if (hasPngSignature(bytes)) return pngHeader(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpegHeader(bytes);
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webpHeader(bytes);
  const gif = ascii(bytes, 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return gifHeader(bytes);
  if (ascii(bytes, 4, 4) === 'ftyp') return avifHeader(bytes);
  return null;
}

/**
 * sharp, with libvips' operation cache turned off. By default libvips keeps
 * the last 100 operations, and with them buffers it does not count against
 * the cache's 50 MB: libjpeg's whole-image buffers for a progressive JPEG
 * (about 290 MB at the 50 million cap) and the decoded AVIF and GIF frames.
 * On Linux one PDF's prefetch of 24 progressive JPEGs at the cap held over
 * 2.6 GB that way, and at most 764 MB with the cache off. No request here
 * decodes the same bytes twice, so the cache saves nothing. The setting is
 * the process's; it is set again before every decode, so nothing that turned
 * it back on in between keeps it on.
 */
async function loadSharp() {
  const { default: sharp } = await import('sharp');
  sharp.cache(false);
  return sharp;
}

/** The end of the queue of heavy decodes; it never rejects. */
let heavyQueue: Promise<void> = Promise.resolve();

/** Runs `decode` after every heavy decode queued before it has settled. */
function inHeavySlot<T>(decode: () => Promise<T>): Promise<T> {
  const result = heavyQueue.then(decode);
  heavyQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Hands `work` a sharp instance of `bytes`, opened with exactly
 * `{ limitInputPixels: cap, autoOrient: true }` and DECODE_TIMEOUT_SECONDS,
 * and returns what `work` returns. Throws DecodeRefused, without calling sharp,
 * for bytes readImageHeader does not read, a kind not in `kinds`, or a size
 * over the kind's cap; sharp's own errors (a damaged file) reject as they are.
 */
export async function withCappedImage<T>(
  bytes: Uint8Array,
  kinds: readonly ImageKind[],
  work: (image: Sharp) => Promise<T>,
): Promise<T> {
  const header = readImageHeader(bytes);
  if (!header) throw new DecodeRefused('not a PNG, JPEG, WebP, GIF or AVIF image');
  if (!kinds.includes(header.kind)) throw new DecodeRefused(`${header.kind} is not read here`);
  const cap = DECODE_MAX_INPUT_PIXELS[header.kind];
  if (header.width * header.height > cap) {
    throw new DecodeRefused(
      `${header.kind} ${header.width}x${header.height} is over ${cap} pixels`,
    );
  }
  const decode = async () => {
    const sharp = await loadSharp();
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const image = sharp(input, { limitInputPixels: cap, autoOrient: true });
    return work(image.timeout({ seconds: DECODE_TIMEOUT_SECONDS }));
  };
  return header.heavy ? inHeavySlot(decode) : decode();
}

/** A PNG of `bytes` fit inside `maxEdgePx` (aspect kept, never enlarged),
 *  its transparency kept. Throws as withCappedImage does. */
export async function pngFitInside(
  bytes: Uint8Array,
  kinds: readonly ImageKind[],
  maxEdgePx: number,
): Promise<Buffer> {
  return withCappedImage(bytes, kinds, (image) =>
    image
      .resize({ width: maxEdgePx, height: maxEdgePx, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer(),
  );
}

export interface PassThroughLimits {
  /** The longest edge, in pixels, a file may have to pass as it is. */
  maxEdgePx: number;
  /** The most bytes a file may have to pass as it is. */
  maxBytes: number;
}

const inflateAsync = promisify(inflate);

/**
 * Whether PNG bytes may reach react-pdf unchanged: the IHDR as
 * readPngIhdr reads it (not interlaced, both sides within maxEdgePx), at most
 * maxBytes, every chunk inside the file, no IHDR but the first, IEND reached,
 * and the IDAT data (every IDAT before IEND, joined) inflating to exactly the
 * rows the IHDR states, each starting with a filter type from 0 to 4. The
 * inflate stops at that many bytes. png-js, which pdfkit runs over every
 * pixel of a PNG with transparency, throws on any other filter type inside
 * zlib's callback, which ends the process. png-js must also walk the chunks
 * as this does, so no tRNS chunk for a colour type with alpha (png-js does
 * not move past its data), and no tEXt chunk over PNG_MAX_TEXT_CHUNK_BYTES.
 */
export async function pngPassesUnchanged(
  bytes: Uint8Array,
  limits: PassThroughLimits,
): Promise<boolean> {
  if (bytes.length > limits.maxBytes) return false;
  const ihdr = readPngIhdr(bytes);
  if (!ihdr || ihdr.interlaced) return false;
  if (ihdr.width > limits.maxEdgePx || ihdr.height > limits.maxEdgePx) return false;
  const view = viewOf(bytes);
  const idat: Uint8Array[] = [];
  let at = 8;
  let ended = false;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    if (length > INT31_MAX || at + 12 + length > bytes.length) return false;
    const type = ascii(bytes, at + 4, 4);
    if (type === 'IHDR' && at !== 8) return false;
    // The PNG specification allows tRNS only for colour types without an
    // alpha channel. For 4 and 6 png-js reads none of its data and goes on
    // to read the chunks inside it, which may hold an IDAT and IEND of their
    // own: png-js would decode rows this walk never checked.
    if (type === 'tRNS' && (ihdr.colourType === 4 || ihdr.colourType === 6)) return false;
    if (type === 'tEXt' && length > PNG_MAX_TEXT_CHUNK_BYTES) return false;
    if (type === 'IDAT') idat.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
    if (type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!ended || idat.length === 0) return false;
  // Nothing may follow the end chunk of a PNG passed on as it is (part 6): a
  // file with bytes after its end is re-made instead.
  if (at !== bytes.length) return false;
  const rowBytes = Math.ceil((ihdr.width * ihdr.bitDepth * PNG_CHANNELS[ihdr.colourType]!) / 8);
  const expected = ihdr.height * (1 + rowBytes);
  let rows: Buffer;
  try {
    rows = await inflateAsync(Buffer.concat(idat), { maxOutputLength: expected });
  } catch {
    return false;
  }
  if (rows.length !== expected) return false;
  for (let row = 0; row < expected; row += 1 + rowBytes) {
    if (rows[row]! > PNG_LAST_FILTER_TYPE) return false;
  }
  return true;
}

/**
 * The most parts of one JPEG that passes unchanged: its marker segments, and
 * the frame and scan components and Huffman and quantization tables inside
 * them. react-pdf reads a JPEG with jay-peg, which turns every one of these
 * into an object, synchronously, at about a microsecond each, with nothing
 * else on the server running meanwhile. JPEGs sharp makes have 22 (baseline)
 * to 54 (progressive); a 1 MiB file of nothing but empty comment segments has
 * over 262,000, which took jay-peg 0.3 to 0.5 s each time it was drawn.
 */
export const JPEG_MAX_PARSED_PARTS = 256;


/**
 * A JPEG's frame when the whole file, SOI to EOI, reads exactly as jay-peg
 * reads it (react-pdf's JPEG reader, which parses every segment and skips
 * whatever follows EOI), and cheaply:
 *   - each marker exactly where the segment before it ends or, after a scan
 *     (SOS) header, where its entropy-coded data ends (scanDataEnd);
 *   - only markers encoders write: one frame (SOF0, SOF1 or SOF2) before
 *     any scan, DHT, DQT, DRI, SOS, APP0, APP2 to APP15 and COM, nothing else
 *     (no APP1, whose EXIF jay-peg parses entry by entry, no DAC, no second
 *     SOI, no restart marker outside a scan);
 *   - each segment jay-peg reads field by field exactly as long as that
 *     reading (a frame 8 + 3 per component, a scan header 6 + 2 per
 *     component, DRI 4, APP0 16 for its JFIF fields, DQT 2 + 65 per table),
 *     so it never reads a segment's contents as markers;
 *   - at least one scan, and at most JPEG_MAX_PARSED_PARTS parts.
 * null when any of these fails.
 */
function jpegFrameAsJayPegReadsIt(bytes: Uint8Array): JpegFrame | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let frame: JpegFrame | null = null;
  let scans = 0;
  let parts = 1;
  let at = 2;
  for (;;) {
    if (at + 2 > bytes.length || bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    parts += 1;
    // Nothing may follow the end marker of a JPEG passed on as it is (part 6).
    if (marker === 0xd9) {
      return frame && scans > 0 && parts <= JPEG_MAX_PARSED_PARTS && at + 2 === bytes.length ? frame : null;
    }
    if (at + 4 > bytes.length) return null;
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    let next = end;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const components = bytes[at + 9] ?? 0;
      if (frame || scans > 0 || length !== 8 + 3 * components) return null;
      parts += components;
      frame = {
        marker,
        height: (bytes[at + 5]! << 8) | bytes[at + 6]!,
        width: (bytes[at + 7]! << 8) | bytes[at + 8]!,
        components,
      };
    } else if (marker === 0xc4) {
      // jay-peg's DHT reader: tables of an id, 16 code counts and the codes,
      // one after another until the segment ends.
      for (let table = at + 4; table < end && parts <= JPEG_MAX_PARSED_PARTS; parts += 1) {
        let codes = 0;
        for (let i = table + 1; i < Math.min(table + 17, end); i += 1) codes += bytes[i]!;
        table += 17 + codes;
      }
    } else if (marker === 0xdb) {
      if ((length - 2) % 65 !== 0) return null;
      parts += (length - 2) / 65;
    } else if (marker === 0xda) {
      const components = bytes[at + 4] ?? 0;
      if (!frame || length !== 6 + 2 * components) return null;
      parts += components;
      scans += 1;
      next = scanDataEnd(bytes, end);
      if (next === -1) return null;
    } else if (marker === 0xdd || marker === 0xe0) {
      if (length !== (marker === 0xdd ? 4 : 16)) return null;
    } else if (!(marker >= 0xe2 && marker <= 0xef) && marker !== 0xfe) {
      return null;
    }
    if (parts > JPEG_MAX_PARSED_PARTS) return null;
    at = next;
  }
}

/**
 * Whether JPEG bytes may reach react-pdf unchanged: at most maxBytes, the
 * whole file reading as jay-peg reads it within JPEG_MAX_PARSED_PARTS
 * (jpegFrameAsJayPegReadsIt: so no APP1 segment, EXIF or XMP, and no
 * orientation to apply), and a baseline, extended or progressive Huffman
 * frame (SOF0, SOF1, SOF2) of 1 or 3 components with both sides within
 * maxEdgePx. Anything else is re-made, its orientation applied.
 */
export function jpegPassesUnchanged(bytes: Uint8Array, limits: PassThroughLimits): boolean {
  if (bytes.length > limits.maxBytes) return false;
  const frame = jpegFrameAsJayPegReadsIt(bytes);
  if (!frame) return false;
  if (frame.components !== 1 && frame.components !== 3) return false;
  return (
    frame.width >= 1 &&
    frame.height >= 1 &&
    frame.width <= limits.maxEdgePx &&
    frame.height <= limits.maxEdgePx
  );
}
