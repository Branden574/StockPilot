import 'server-only';

import { AsyncLocalStorage } from 'node:async_hooks';
import { promisify } from 'node:util';
import { inflate } from 'node:zlib';

import type { Sharp } from 'sharp';

import {
  avifStillPictureSize,
  gifForDecode,
  iccProfileIsPlain,
  jpegForDecode,
  pngForDecode,
  webpForDecode,
} from '@/lib/image-decode-limits';
import { sniffImage } from '@/lib/image-signature';
import { scanDataEnd, webpCanvasSize } from '@/lib/image-structure';

/** The AVIF box limits, read by the box reader both decoders share
 *  (lib/image-structure.ts), and the most items the decoder reads an AVIF of
 *  (the upload check reads up to the larger image-structure AVIF_MAX_ITEMS). */
export { AVIF_MAX_BOXES_INSIDE, AVIF_MAX_TOP_LEVEL_BOXES } from '@/lib/image-structure';
export { AVIF_DECODE_MAX_ITEMS as AVIF_MAX_ITEMS } from '@/lib/image-decode-limits';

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
 *     the cropped one (avifStillPictureSize, which reads an AVIF only as a
 *     still picture whose every coded item is bounded).
 *   - boundedDecodeInput refuses, before sharp is called, a format the
 *     caller does not read, any other bytes, a size over the format's cap
 *     (DECODE_MAX_INPUT_PIXELS, or a lower one the caller asks for), and a
 *     file outside the fixed limits of lib/image-decode-limits.ts; and it
 *     returns the bytes sharp may open (a PNG without the chunks the decoder
 *     does not need, a JPEG, WebP or GIF cut at its own end). withCappedImage
 *     is the one place sharp opens a picture: those bytes, that cap (which
 *     libvips checks from the header as well), one page, the EXIF
 *     orientation applied, the embedded colour profile only when plain, and
 *     a time limit, libvips' operation cache off (loadSharp). Decodes that
 *     hold the whole image in memory before any resize (AVIF, GIF, interlaced
 *     PNG, and every JPEG but one sequential scan) run one at a time in each
 *     process. lib/image-reencode.ts decodes through it too.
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

/**
 * sharp's own time limit for one decode. libvips checks it between its
 * operations, so it ends a slow resize or encode, but not a load already
 * running: nothing ends a single load once it starts (libvips gives libheif no
 * way to cancel, and libjpeg, libpng and libwebp read a frame to its end).
 * What bounds a load is the fixed limits checked before it starts
 * (boundedDecodeInput); a load still running after SLOW_DECODE_WARN_MS is
 * logged while it runs, so a file those limits let through slowly shows up.
 */
export const DECODE_TIMEOUT_SECONDS = 20;

/** A decode still running this long is logged (slowDecodeWatch). */
export const SLOW_DECODE_WARN_MS = 5000;

/** The most row bytes (the rows as pdfkit inflates them) a PNG with
 *  transparency may have to reach react-pdf unchanged: pdfkit unfilters
 *  those rows in JavaScript, with nothing else on the server running
 *  meanwhile. A 400 x 400 RGBA 16-bit photo's rows; a larger one is re-made. */
export const PNG_PASS_THROUGH_MAX_ROW_BYTES = 1_280_400;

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
 *  webpCanvasSize, the same read the upload check makes). Heavy over
 *  LIGHT_MAX_PIXELS: libvips holds a WebP's whole picture while it decodes. */
function webpHeader(bytes: Uint8Array): ImageHeader | null {
  const size = webpCanvasSize(bytes);
  if (!size) return null;
  const heavy = size.width * size.height > LIGHT_MAX_PIXELS;
  return { kind: 'webp', width: size.width, height: size.height, heavy };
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
 *  its items, when it is a still picture within the decoder's limits
 *  (avifStillPictureSize, lib/image-decode-limits.ts). */
function avifHeader(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length < 16) return null;
  const box = viewOf(bytes).getUint32(0);
  if (box < 16 || box > AVIF_FTYP_MAX_BYTES || box % 4 !== 0 || box > bytes.length) return null;
  if (sniffImage(bytes)?.kind !== 'avif') return null;
  const coded = avifStillPictureSize(bytes);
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

/** The most heavy decodes one process lets wait for the slot at once. A PDF
 *  prefetch or an export brings at most DOCUMENT_HEAVY_AT_ONCE (inside
 *  withHeavyShare), and a photo upload or share-link view one or two, so
 *  many documents and uploads on one instance still fit. Past it, a decode
 *  is refused at once (DecodeBusy) rather than queued. */
export const HEAVY_MAX_WAITING = 56;

/** The most heavy decodes one document (a PDF prefetch, a spreadsheet or PDF
 *  export) has at the slot at once, running or waiting; its other heavy
 *  decodes wait inside the document (withHeavyShare). Light decodes are not
 *  held back. */
export const DOCUMENT_HEAVY_AT_ONCE = 2;

/** The longest one heavy decode waits for the slot before it is refused
 *  (DecodeBusy). A heavy decode of an ordinary photo takes well under a
 *  second, so a full PDF prefetch drains in a few seconds; a decode still
 *  waiting after this would leave its request little of its 60 s, and it
 *  gets its path's placeholder or answer instead. */
export const HEAVY_MAX_WAIT_MS = 30_000;

/**
 * A decode refused because the one-at-a-time slot is full or was waited on
 * too long, or because its request ended while it waited. A DecodeRefused,
 * so every path answers it as it answers any refusal; it says nothing about
 * the picture, and a cache of refusals must not keep it.
 */
export class DecodeBusy extends DecodeRefused {
  constructor(message: string) {
    super(message);
    this.name = 'DecodeBusy';
  }
}

/** The first line of a sharp 0.35 (libvips 8.18) error about the file
 *  itself: sharp's own header errors (src/common.cc), a warning refused under
 *  failOn, and the loaders' messages (each starts with its libvips domain). */
const SHARP_FILE_ERROR =
  /^(Input buffer has corrupt header|Input buffer contains unsupported image format|Input image exceeds pixel limit|Warning treated as error due to failOn setting|VipsJpeg:|vipspng:|jpegload|pngload|webp|gifload|heif|VipsForeignLoad)/;

/** Words in a sharp error that is about the server, not the file: the
 *  decode's own timeout ("timeout: N% complete", then "killed") and memory
 *  ("vips_tracked: out of memory -- size == N MB", libheif's "Memory
 *  allocation error"). */
const SHARP_RESOURCE_ERROR = /timeout|killed|out of memory|memory allocation|cannot allocate/i;

/**
 * Whether a decode failed because of the picture, so that the same bytes
 * will fail again: a refusal by the decoder's own checks (DecodeRefused, but
 * never DecodeBusy, which says nothing about the picture), or a sharp error
 * about the file. sharp gives its errors no code; the message is the only
 * sign, and an error that also names a timeout or memory, or that this does
 * not recognise, is not the picture's.
 */
export function failedOnThePicture(err: unknown): boolean {
  if (err instanceof DecodeBusy) return false;
  if (err instanceof DecodeRefused) return true;
  if (!(err instanceof Error)) return false;
  if (SHARP_RESOURCE_ERROR.test(err.message)) return false;
  return SHARP_FILE_ERROR.test(err.message);
}

interface HeavyWaiter {
  start(): void;
  cancel(reason: DecodeBusy): void;
}

let heavyRunning = false;
const heavyWaiting: HeavyWaiter[] = [];

/** Starts the next waiting heavy decode, or frees the slot. */
function nextHeavy(): void {
  const waiter = heavyWaiting.shift();
  if (waiter) waiter.start();
  else heavyRunning = false;
}

/**
 * Runs `decode` when no other heavy decode in this process is running, in
 * the order asked. Refused (DecodeBusy) without waiting when
 * HEAVY_MAX_WAITING decodes already wait; after HEAVY_MAX_WAIT_MS of
 * waiting; and when `signal` aborts while it waits (its request is gone),
 * so it never takes the slot. A decode that has started runs to its end.
 * `waitMs` is what is left of HEAVY_MAX_WAIT_MS when the decode already
 * waited inside its document (withHeavyShare).
 * Exported for its tests; every decode reaches it through withCappedImage.
 */
export function inHeavySlot<T>(
  decode: () => Promise<T>,
  signal?: AbortSignal,
  waitMs: number = HEAVY_MAX_WAIT_MS,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new DecodeBusy('the request ended before the decode'));
  const run = (): Promise<T> => {
    const result = Promise.resolve().then(decode);
    void result.then(nextHeavy, nextHeavy);
    return result;
  };
  if (!heavyRunning) {
    heavyRunning = true;
    return run();
  }
  if (heavyWaiting.length >= HEAVY_MAX_WAITING) {
    return Promise.reject(new DecodeBusy('too many decodes waiting'));
  }
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const at = heavyWaiting.indexOf(waiter);
      if (at !== -1) heavyWaiting.splice(at, 1);
    };
    const waiter: HeavyWaiter = {
      start() {
        leave();
        run().then(resolve, reject);
      },
      cancel(reason) {
        leave();
        reject(reason);
      },
    };
    const onAbort = () =>
      waiter.cancel(new DecodeBusy('the request ended while the decode waited'));
    timer = setTimeout(
      () => waiter.cancel(new DecodeBusy('waited too long for a decode')),
      Math.max(0, waitMs),
    );
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    heavyWaiting.push(waiter);
  });
}

/** How many heavy decodes wait for the slot now (for tests). */
export function heavyDecodesWaiting(): number {
  return heavyWaiting.length;
}

/** One document's share of the heavy slot (withHeavyShare). */
interface HeavyShare {
  /** The document's heavy decodes now at the slot, running or waiting. */
  atSlot: number;
  /** Its heavy decodes waiting for one of those places, in order. */
  queue: Array<() => void>;
  signal?: AbortSignal;
}

const heavyShares = new AsyncLocalStorage<HeavyShare>();

/**
 * Runs `work` (one document's image work: a PDF prefetch or an export) with
 * its heavy decodes held to DOCUMENT_HEAVY_AT_ONCE at the slot, so one
 * document with many large pictures cannot fill the slot's queue for every
 * other request on the instance. The rest wait inside the document, in
 * order; the wait there counts toward the same HEAVY_MAX_WAIT_MS, and
 * `signal` (the document's request) drops a waiting decode as inHeavySlot's
 * does, both with DecodeBusy. Light decodes run as before.
 *
 * Carried by AsyncLocalStorage, not an argument: the decodes run inside
 * unstable_cache functions whose arguments are their cache keys.
 */
export function withHeavyShare<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return heavyShares.run({ atSlot: 0, queue: [], signal }, work);
}

/** `decode` through the heavy slot, within `share` when there is one. */
function heavyDecode<T>(
  decode: () => Promise<T>,
  share: HeavyShare | undefined,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!share) return inHeavySlot(decode, signal);
  const askedAt = Date.now();
  const atSlot = (): Promise<T> => {
    share.atSlot++;
    const result = inHeavySlot(decode, signal, HEAVY_MAX_WAIT_MS - (Date.now() - askedAt));
    const done = () => {
      share.atSlot--;
      share.queue.shift()?.();
    };
    void result.then(done, done);
    return result;
  };
  if (signal?.aborted) return Promise.reject(new DecodeBusy('the request ended before the decode'));
  if (share.atSlot < DOCUMENT_HEAVY_AT_ONCE) return atSlot();
  return new Promise<T>((resolve, reject) => {
    const leave = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const at = share.queue.indexOf(go);
      if (at !== -1) share.queue.splice(at, 1);
    };
    const go = () => {
      leave();
      atSlot().then(resolve, reject);
    };
    const refuse = (reason: DecodeBusy) => {
      leave();
      reject(reason);
    };
    const onAbort = () => refuse(new DecodeBusy('the request ended while the decode waited'));
    const timer = setTimeout(
      () => refuse(new DecodeBusy('waited too long for a decode')),
      HEAVY_MAX_WAIT_MS,
    );
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    share.queue.push(go);
  });
}

/**
 * The most pixels a WebP, or a picture of any kind turned by its EXIF
 * orientation and decoded at full size, may have and still decode alongside
 * others. Both hold the whole picture while they decode (WebP has no
 * row-by-row decode in libvips; sharp copies a turned picture to memory), at
 * an estimated 7 bytes a pixel 24 at once (one PDF prefetch) at this size
 * come to about 700 MB. Every
 * photo the web uploader stores (at most 2048 px on its longest edge,
 * IMAGE_VARIANTS.master) and every thumbnail is under it, so they stay
 * light; larger pictures run one at a time.
 */
export const LIGHT_MAX_PIXELS = 2048 * 2048;

/**
 * The bounded entry every decode goes through: the header (readImageHeader),
 * the kind, then the fixed limits of the kind (lib/image-decode-limits.ts),
 * and the size, the larger of the header's and the one those limits read,
 * against the kind's cap (DECODE_MAX_INPUT_PIXELS) or `maxPixels` when
 * lower. Throws DecodeRefused for anything else. `input` and `cap` are what
 * sharp is opened with; `header.heavy` whether the decode holds the whole
 * picture: as the format's rules say, and a WebP over LIGHT_MAX_PIXELS.
 * (withCappedImage adds one case: a picture turned at its full size.)
 */
export function boundedDecodeInput(
  bytes: Uint8Array,
  kinds: readonly ImageKind[],
  maxPixels?: number,
): { header: ImageHeader; input: Buffer; cap: number } {
  if (maxPixels !== undefined && !(maxPixels >= 1)) {
    throw new DecodeRefused('the pixel limit asked for is not a number of pixels');
  }
  const read = readImageHeader(bytes);
  if (!read) throw new DecodeRefused('not a PNG, JPEG, WebP, GIF or AVIF image');
  if (!kinds.includes(read.kind)) throw new DecodeRefused(`${read.kind} is not read here`);
  const header = { ...read };
  const cap = Math.min(DECODE_MAX_INPUT_PIXELS[header.kind], maxPixels ?? Infinity);
  const overCap = () =>
    new DecodeRefused(`${header.kind} ${header.width}x${header.height} is over ${cap} pixels`);
  if (header.width * header.height > cap) throw overCap();
  let input: Uint8Array | null = null;
  switch (header.kind) {
    case 'png':
      input = pngForDecode(bytes);
      break;
    case 'jpeg': {
      const jpeg = jpegForDecode(bytes);
      if (jpeg) header.heavy = jpeg.heavy;
      input = jpeg?.input ?? null;
      break;
    }
    case 'webp':
      input = webpForDecode(bytes);
      header.heavy = header.width * header.height > LIGHT_MAX_PIXELS;
      break;
    case 'gif': {
      const gif = gifForDecode(bytes);
      if (gif) {
        header.width = Math.max(header.width, gif.size.width);
        header.height = Math.max(header.height, gif.size.height);
      }
      input = gif?.input ?? null;
      break;
    }
    case 'avif':
      // readImageHeader read it within avifStillPictureSize's limits.
      input = bytes;
      break;
  }
  if (!input) throw new DecodeRefused(`a ${header.kind} outside the limits read here`);
  if (header.width * header.height > cap) throw overCap();
  return { header, cap, input: Buffer.from(input.buffer, input.byteOffset, input.byteLength) };
}

/** Options for one decode. */
export interface DecodeLimits {
  /** A pixel limit lower than the kind's cap. */
  maxInputPixels?: number;
  /** sharp's failOn: 'warning' (the default) refuses a file with any decode
   *  warning; 'none' decodes what it can of a damaged one. */
  failOn?: 'warning' | 'none';
  /** The picture is decoded at its full size (a re-encode, no resize): one
   *  over LIGHT_MAX_PIXELS that its EXIF orientation turns then runs in the
   *  heavy slot (turnsWholePicture). */
  fullSize?: boolean;
  /** The request's signal: a heavy decode still waiting when it aborts is
   *  dropped (DecodeBusy). */
  signal?: AbortSignal;
}

/**
 * Hands `work` a sharp instance of the bytes boundedDecodeInput returns,
 * opened with exactly `{ limitInputPixels: cap, autoOrient: true, pages: 1,
 * failOn, ignoreIcc }` and DECODE_TIMEOUT_SECONDS, and returns what
 * `work` returns. One page or frame (no page is named: sharp then reads an
 * AVIF's primary picture). The embedded colour profile, read from the header first
 * (metadata(), which applies none), is applied only when iccProfileIsPlain;
 * otherwise sharp ignores it, and the picture decodes with its colours
 * unconverted. Throws DecodeRefused, without calling sharp, as
 * boundedDecodeInput does; sharp's own errors (a damaged file) reject as they
 * are. Heavy decodes run one at a time in each process (inHeavySlot, which
 * refuses with DecodeBusy past its queue and wait limits), at most
 * DOCUMENT_HEAVY_AT_ONCE of a document's at the slot (withHeavyShare). A decode still
 * running after SLOW_DECODE_WARN_MS, the header read included, is logged
 * while it runs (slowDecodeWatch).
 */
export async function withCappedImage<T>(
  bytes: Uint8Array,
  kinds: readonly ImageKind[],
  work: (image: Sharp) => Promise<T>,
  limits: DecodeLimits = {},
): Promise<T> {
  const { header, input, cap } = boundedDecodeInput(bytes, kinds, limits.maxInputPixels);
  const failOn = limits.failOn === 'none' ? 'none' : 'warning';
  const sharp = await loadSharp();
  const open = (ignoreIcc: boolean) =>
    sharp(input, { limitInputPixels: cap, autoOrient: true, pages: 1, failOn, ignoreIcc });
  const watch = slowDecodeWatch(header, input.byteLength);
  try {
    // The header only: no pixels are decoded here.
    const { icc, orientation } = await open(false).metadata();
    const decode = () => {
      const image = open(icc !== undefined && !iccProfileIsPlain(icc));
      return work(image.timeout({ seconds: DECODE_TIMEOUT_SECONDS }));
    };
    const heavy =
      header.heavy ||
      (limits.fullSize === true &&
        turnsWholePicture(orientation) &&
        header.width * header.height > LIGHT_MAX_PIXELS);
    if (!heavy) return await decode();
    const share = heavyShares.getStore();
    return await heavyDecode(decode, share, limits.signal ?? share?.signal);
  } finally {
    watch.end();
  }
}

/** Whether sharp's autoOrient copies the whole picture into memory for this
 *  EXIF orientation when no resize follows: every orientation with a turn
 *  (3 to 8; 2 is a mirror only). sharp 0.35 (src/pipeline.cc) applies the
 *  turn after any resize through StaySequential, which copies the image it
 *  is handed to memory when a turn is needed; with no resize that is the
 *  full-size picture. */
function turnsWholePicture(orientation: number | undefined): boolean {
  return orientation !== undefined && orientation >= 3 && orientation <= 8;
}

/**
 * Logs a decode that is still running SLOW_DECODE_WARN_MS after it starts,
 * at that moment (so one that never returns, or ends the process, is still
 * logged), and its time when it ends: the kind, size and bytes, never where
 * the file came from. end() clears the timer.
 */
function slowDecodeWatch(header: ImageHeader, byteLength: number): { end(): void } {
  const what = `${header.kind} ${header.width}x${header.height}, ${byteLength} bytes`;
  const started = performance.now();
  const timer = setTimeout(() => {
    console.warn(
      `[image-decode] slow decode still running: ${what}, over ${SLOW_DECODE_WARN_MS} ms`,
    );
  }, SLOW_DECODE_WARN_MS);
  timer.unref?.();
  return {
    end() {
      clearTimeout(timer);
      const ms = Math.round(performance.now() - started);
      if (ms > SLOW_DECODE_WARN_MS) {
        console.warn(`[image-decode] slow decode: ${what}, ${ms} ms`);
      }
    },
  };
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
 * A PNG with transparency (an alpha channel or a tRNS chunk), whose rows
 * pdfkit unfilters in JavaScript, passes only with rows of at most
 * PNG_PASS_THROUGH_MAX_ROW_BYTES; a larger one is re-made by sharp.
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
  let transparency = ihdr.colourType === 4 || ihdr.colourType === 6;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    if (length > INT31_MAX || at + 12 + length > bytes.length) return false;
    const type = ascii(bytes, at + 4, 4);
    if (type === 'IHDR' && at !== 8) return false;
    if (type === 'tRNS') transparency = true;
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
  if (transparency && expected > PNG_PASS_THROUGH_MAX_ROW_BYTES) return false;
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
      return frame && scans > 0 && parts <= JPEG_MAX_PARSED_PARTS && at + 2 === bytes.length
        ? frame
        : null;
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
