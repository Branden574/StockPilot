/**
 * A PICTURE'S OWN STRUCTURE, READ FROM ITS BYTES (part 6, stage 6d): where
 * the picture ends by its own structure, and how many pixels its header says
 * it holds. Pure: bytes in, numbers out. Nothing here decodes a pixel.
 *
 * Two readers share this module:
 *   - the upload check (lib/document-threat-scan.ts), which compares the end
 *     found here with the end of the file and the size with IMAGE_MAX_PIXELS;
 *   - the capped decoder (lib/image-decode.ts and lib/image-decode-limits.ts),
 *     whose ISO box reader moved here unchanged, so both read a box the same
 *     way. The decoder reads an AVIF more strictly than avifCodedSize below
 *     (avifStillPictureSize), with the same box and field readers.
 *
 * Each walk goes FORWARD from the first byte along the structure the format
 * defines (PNG chunks, JPEG segments and scans, WebP chunks, ISO boxes),
 * each step bounded by the file and by a count, so a walk costs at most one
 * pass over the file. A walk that cannot reach the end of the picture says
 * so (`end: null`); it never guesses.
 */

/**
 * The most pixels a picture's header may state before the upload check
 * refuses it: 16384 x 16384. Above the largest phone sensor (200 MP, about
 * 16384 x 12288) and the largest WebP (16383 x 16383), so no camera photo or
 * screenshot reaches it; a picture past it is a few bytes that would make
 * every browser that shows it, and every model it is sent to, hold that many
 * pixels. One edge alone is never compared (a panorama is long and thin).
 */
export const IMAGE_MAX_PIXELS = 16_384 * 16_384;

/** At or over this many pixels (and under the ceiling) the check only notes it. */
export const IMAGE_NOTE_PIXELS = 100_000_000;

/**
 * The most top-level boxes the upload check walks in a HEIC or AVIF. Phone
 * photos hold three (ftyp, meta, mdat); an animated AVIF cut into fragments
 * holds two per fragment. A walk reads 8 to 16 bytes per box, so this many
 * costs well under a millisecond. Past it the file could not be checked.
 */
export const HEIF_MAX_TOP_LEVEL_BOXES_WALKED = 65_536;

/** The largest ftyp box a HEIC or AVIF may open with (real ones are under 64 bytes). */
export const HEIF_FTYP_MAX_BYTES = 4096;

/** The most PNG chunks or JPEG segments a walk takes before it stops and says it could not reach the end. */
export const IMAGE_MAX_PARTS_WALKED = 1 << 20;

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The `length` bytes at `start` as Latin-1, or '' past the end. */
function ascii(bytes: Uint8Array, start: number, length: number): string {
  if (start + length > bytes.length) return '';
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

/** Four bytes at `at`, big-endian, unsigned. */
function be32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at]! << 24) >>> 0) + (bytes[at + 1]! << 16) + (bytes[at + 2]! << 8) + bytes[at + 3]!
  );
}

/** Four bytes at `at`, little-endian, unsigned. */
function le32(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
  );
}

/** Whether the four bytes at `at` are printable ASCII, as every box and chunk type is. */
function isPrintableFourCc(bytes: Uint8Array, at: number): boolean {
  if (at + 4 > bytes.length) return false;
  for (let i = at; i < at + 4; i += 1) {
    const b = bytes[i]!;
    if (b < 0x20 || b > 0x7e) return false;
  }
  return true;
}

// ═══════════════════ ISO boxes and the AVIF size (moved from lib/image-decode.ts) ═══════════════════

/**
 * The most boxes an AVIF may hold at its top level (ftyp included), and
 * inside each of meta, iprp and ipco. Files sharp and libavif write hold 3
 * at the top level and under 20 in each of the others. The header read runs
 * on the main thread before any decode, and without a limit 8 MiB of empty
 * boxes took it 0.24 s each time the photo was read.
 */
export const AVIF_MAX_TOP_LEVEL_BOXES = 64;
export const AVIF_MAX_BOXES_INSIDE = 256;
/** The most items an AVIF may describe (iinf, iloc and ipma entries): a
 *  4096 x 4096 grid of 256 x 256 tiles, with an alpha grid as well, is 514. */
export const AVIF_MAX_ITEMS = 1024;

export interface IsoBox {
  type: string;
  /** Where the box's contents start, after its size and type. */
  body: number;
  end: number;
}

/**
 * The box whose header is at `at`, inside `end`, or null when its header
 * does not fit, its size is under its header, or it runs past `end`. A size
 * of 0 runs to `end`; a 64-bit size must fit in 32 bits. The one reader of a
 * box header: isoBoxes below, and the upload check's walk of a picture's top
 * level (heifStructure).
 */
export function isoBoxAt(bytes: Uint8Array, at: number, end: number): IsoBox | null {
  if (at < 0 || at + 8 > end || end > bytes.length) return null;
  let size = be32(bytes, at);
  let header = 8;
  if (size === 1) {
    if (at + 16 > end || be32(bytes, at + 8) !== 0) return null;
    size = be32(bytes, at + 12);
    header = 16;
  } else if (size === 0) {
    size = end - at;
  }
  if (size < header || at + size > end) return null;
  return { type: ascii(bytes, at + 4, 4), body: at + header, end: at + size };
}

/** The boxes that exactly fill `start` to `end`, or null when a box's size
 *  is under its header or runs past `end`, or there are more than
 *  `maxBoxes`. A size of 0 runs to `end`; a 64-bit size must fit in 32 bits. */
export function isoBoxes(
  bytes: Uint8Array,
  start: number,
  end: number,
  maxBoxes: number,
): IsoBox[] | null {
  const boxes: IsoBox[] = [];
  for (let at = start; at < end;) {
    if (boxes.length === maxBoxes) return null;
    const box = isoBoxAt(bytes, at, end);
    if (!box) return null;
    boxes.push(box);
    at = box.end;
  }
  return boxes;
}

export type Size = { width: number; height: number };

function larger(a: Size | null, b: Size): Size {
  return a && a.width * a.height >= b.width * b.height ? a : b;
}

/** The ispe property's size (a full box: version and flags, width,
 *  height), or null when it is too short or a side is 0. */
export function ispeSize(bytes: Uint8Array, ispe: IsoBox): Size | null {
  if (ispe.end - ispe.body < 12) return null;
  const view = viewOf(bytes);
  const width = view.getUint32(ispe.body + 4);
  const height = view.getUint32(ispe.body + 8);
  return width < 1 || height < 1 ? null : { width, height };
}

/** A reader of big-endian fields from `at` up to `end`; each read gives
 *  null past `end`. A field of 8 bytes must fit in 32 bits. */
export function fieldReader(bytes: Uint8Array, at: number, end: number) {
  const view = viewOf(bytes);
  return {
    get at() {
      return at;
    },
    skip(size: number): boolean {
      at += size;
      return at <= end;
    },
    read(size: number): number | null {
      if (at + size > end) return null;
      const start = at;
      at += size;
      switch (size) {
        case 0:
          return 0;
        case 1:
          return bytes[start]!;
        case 2:
          return view.getUint16(start);
        case 4:
          return view.getUint32(start);
        case 8:
          return view.getUint32(start) === 0 ? view.getUint32(start + 4) : null;
        default:
          return null;
      }
    },
  };
}

/** The id and type of every item iinf describes as a grid or an overlay
 *  (iovl), or null when its entries do not read. Entries of version 0 and 1
 *  state no item type, so they are no image. */
function avifDerivedItems(
  bytes: Uint8Array,
  inMeta: IsoBox[],
): Array<{ id: number; type: string }> | null {
  const iinf = inMeta.find((b) => b.type === 'iinf');
  if (!iinf) return [];
  const header = fieldReader(bytes, iinf.body, iinf.end);
  const version = header.read(1);
  if (version === null || !header.skip(3) || header.read(version === 0 ? 2 : 4) === null) {
    return null;
  }
  const entries = isoBoxes(bytes, header.at, iinf.end, AVIF_MAX_ITEMS);
  if (!entries) return null;
  const derived: Array<{ id: number; type: string }> = [];
  for (const infe of entries.filter((b) => b.type === 'infe')) {
    const entry = fieldReader(bytes, infe.body, infe.end);
    const infeVersion = entry.read(1);
    if (infeVersion === null) return null;
    if (infeVersion < 2) continue;
    entry.skip(3);
    const id = entry.read(infeVersion === 2 ? 2 : 4);
    if (id === null || !entry.skip(2) || entry.at + 4 > infe.end) return null;
    const type = ascii(bytes, entry.at, 4);
    if (type === 'grid' || type === 'iovl') derived.push({ id, type });
  }
  return derived;
}

/** Where each item's data is, by its iloc entry: one extent of a stated
 *  length, in the file (construction method 0) or in idat (1), in this file
 *  (data reference 0), or null for an entry of any other kind. null for the
 *  whole map when iloc does not read or holds two entries for one item (the
 *  size counted must come from the data libheif reads). One pass, so a file
 *  of many grids costs no more than its size. */
function avifItemData(
  bytes: Uint8Array,
  inMeta: IsoBox[],
): Map<number, { start: number; end: number } | null> | null {
  const iloc = inMeta.find((b) => b.type === 'iloc');
  if (!iloc) return null;
  const r = fieldReader(bytes, iloc.body, iloc.end);
  const version = r.read(1);
  if (version === null || version > 2 || !r.skip(3)) return null;
  const sizes = r.read(2);
  if (sizes === null) return null;
  const offsetSize = sizes >> 12;
  const lengthSize = (sizes >> 8) & 0xf;
  const baseSize = (sizes >> 4) & 0xf;
  const indexSize = version > 0 ? sizes & 0xf : 0;
  if (![offsetSize, lengthSize, baseSize, indexSize].every((n) => n === 0 || n === 4 || n === 8)) {
    return null;
  }
  const idSize = version < 2 ? 2 : 4;
  const count = r.read(idSize);
  if (count === null || count > AVIF_MAX_ITEMS) return null;
  const idat = inMeta.find((b) => b.type === 'idat');
  const located = new Map<number, { start: number; end: number } | null>();
  for (let i = 0; i < count; i += 1) {
    const id = r.read(idSize);
    // 12 reserved bits, then the construction method.
    const method = version > 0 ? r.read(2) : 0;
    const dataReference = r.read(2);
    const base = r.read(baseSize);
    const extents = r.read(2);
    if (id === null || method === null || dataReference === null || base === null) return null;
    if (extents === null || located.has(id)) return null;
    if (dataReference !== 0 || extents !== 1) {
      located.set(id, null);
      if (!r.skip(extents * (indexSize + offsetSize + lengthSize))) return null;
      continue;
    }
    if (!r.skip(indexSize)) return null;
    const offset = r.read(offsetSize);
    const length = r.read(lengthSize);
    if (offset === null || length === null) return null;
    let start: number | null = null;
    let end = bytes.length;
    if (method === 0) {
      start = base + offset;
    } else if (method === 1 && idat) {
      start = idat.body + base + offset;
      end = idat.end;
    }
    located.set(
      id,
      start !== null && start + length <= end ? { start, end: start + length } : null,
    );
  }
  return located;
}

/** The size each item's first associated ispe states (ipma, its property
 *  indexes counted from 1 into ipco), by item id. null when ipma does not
 *  read, or its boxes hold more than AVIF_MAX_ITEMS entries between them.
 *  One pass over every ipma box (libheif merges them). */
function avifItemIspes(
  bytes: Uint8Array,
  inIprp: IsoBox[],
  properties: IsoBox[],
): Map<number, Size> | null {
  const ispes = new Map<number, Size>();
  let entries = 0;
  for (const ipma of inIprp.filter((b) => b.type === 'ipma')) {
    const r = fieldReader(bytes, ipma.body, ipma.end);
    const version = r.read(1);
    // The low byte of the 24 flag bits.
    const flags = r.skip(2) ? r.read(1) : null;
    const count = r.read(4);
    if (version === null || flags === null || count === null) return null;
    entries += count;
    if (entries > AVIF_MAX_ITEMS) return null;
    const wideIndex = (flags & 1) === 1;
    for (let i = 0; i < count; i += 1) {
      const id = r.read(version < 1 ? 2 : 4);
      const associations = r.read(1);
      if (id === null || associations === null) return null;
      for (let j = 0; j < associations; j += 1) {
        const association = r.read(wideIndex ? 2 : 1);
        if (association === null) return null;
        if (ispes.has(id)) continue;
        const property = properties[(association & (wideIndex ? 0x7fff : 0x7f)) - 1];
        const size = property?.type === 'ispe' ? ispeSize(bytes, property) : null;
        if (size) ispes.set(id, size);
      }
    }
  }
  return ispes;
}

/** The one box of `type` among `boxes`, or null when there is none or more
 *  than one. */
export function onlyBox(boxes: IsoBox[], type: string): IsoBox | null {
  const found = boxes.filter((b) => b.type === type);
  return found.length === 1 ? found[0]! : null;
}

/** Whether `boxes` hold at most one box of each of `types`. */
export function atMostOneOf(boxes: IsoBox[], types: readonly string[]): boolean {
  return types.every((type) => boxes.filter((b) => b.type === type).length <= 1);
}

/**
 * The size a grid item's data states (ImageGrid: version 0, flags, rows and
 * columns less one, then the output width and height in 16 bits, or 32 when
 * flags bit 0 is set), or null when it cannot be read.
 */
function avifGridOutput(bytes: Uint8Array, data: { start: number; end: number }): Size | null {
  const r = fieldReader(bytes, data.start, data.end);
  const version = r.read(1);
  const flags = r.read(1);
  if (version !== 0 || flags === null || !r.skip(2)) return null;
  const size = (flags & 1) === 1 ? 4 : 2;
  const width = r.read(size);
  const height = r.read(size);
  if (!width || !height) return null;
  return { width, height };
}

/**
 * The largest size libheif may decode any item of an AVIF at. That is
 * every ispe property in meta > iprp > ipco (meta and ispe are full boxes,
 * so their contents start after 4 bytes of version and flags): libheif
 * decodes a coded item at its ispe and refuses data of any other size, then
 * applies a crop (clap), while sharp's pixel limit compares against the size
 * after the crop, so a 64 x 64 crop of an 8192 x 8192 image would pass it.
 *
 * A derived item is made at the size its own data states, not at its ispe:
 * libheif 1.23 allocates a grid's output size, or an overlay's canvas,
 * before it reads a tile. So each grid's output size counts as well, and a
 * file is refused (null) when a grid's data cannot be read or states a
 * larger width or height than the grid's own ispe, and when it holds an
 * overlay (iovl) at all: overlays are rare, and refusing them keeps their
 * canvas and offsets out of reach.
 *
 * The boxes read must be the ones libheif decodes. It reads the LAST meta
 * box at the top level, and the first iinf, iloc, iprp, idat and ipco, so a
 * file with a harmless meta before a second one would read here as the
 * harmless one and decode as the other. A file is refused when it holds
 * more than one meta, or a meta more than one of those boxes (files sharp
 * and libavif write hold one of each).
 *
 * null as well when the boxes do not fill their parents, are more than
 * AVIF_MAX_TOP_LEVEL_BOXES or AVIF_MAX_BOXES_INSIDE, or there is no ispe.
 *
 * `end` is where the top-level boxes stop: the whole file for the decoder,
 * and the end of the box chain for the upload check (zero padding after it is
 * not a box). HEIC is the same container, and is read the same way.
 */
export function avifCodedSize(bytes: Uint8Array, end: number = bytes.length): Size | null {
  const top = isoBoxes(bytes, 0, end, AVIF_MAX_TOP_LEVEL_BOXES);
  const meta = top && onlyBox(top, 'meta');
  if (!meta) return null;
  const inMeta = isoBoxes(bytes, meta.body + 4, meta.end, AVIF_MAX_BOXES_INSIDE);
  if (!inMeta || !atMostOneOf(inMeta, ['iinf', 'iloc', 'iprp', 'idat'])) return null;
  const iprp = onlyBox(inMeta, 'iprp');
  const inIprp = iprp && isoBoxes(bytes, iprp.body, iprp.end, AVIF_MAX_BOXES_INSIDE);
  const ipco = inIprp && onlyBox(inIprp, 'ipco');
  const properties = ipco && isoBoxes(bytes, ipco.body, ipco.end, AVIF_MAX_BOXES_INSIDE);
  if (!inIprp || !properties) return null;
  let largest: Size | null = null;
  for (const ispe of properties.filter((b) => b.type === 'ispe')) {
    const size = ispeSize(bytes, ispe);
    if (!size) return null;
    largest = larger(largest, size);
  }
  const derived = avifDerivedItems(bytes, inMeta);
  if (!derived) return null;
  if (derived.length === 0) return largest;
  if (derived.some((item) => item.type === 'iovl')) return null;
  const located = avifItemData(bytes, inMeta);
  const ispes = avifItemIspes(bytes, inIprp, properties);
  if (!located || !ispes) return null;
  for (const item of derived) {
    const data = located.get(item.id);
    const output = data && avifGridOutput(bytes, data);
    const ispe = ispes.get(item.id);
    if (!output || !ispe || output.width > ispe.width || output.height > ispe.height) return null;
    largest = larger(largest, output);
  }
  return largest;
}

/** Where a scan's entropy-coded data, from `start`, ends: at the first FF
 *  followed by anything but 00 or a restart marker (RST0-7), as jay-peg
 *  looks for it. -1 when there is no such FF. */
export function scanDataEnd(bytes: Uint8Array, start: number): number {
  const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = whole.indexOf(0xff, start); at !== -1; at = whole.indexOf(0xff, at + 1)) {
    const next = whole[at + 1];
    if (next === undefined || (next !== 0x00 && (next < 0xd0 || next > 0xd7))) return at;
  }
  return -1;
}

// ═══════════════════ where a picture ends, by its own structure ═══════════════════

/**
 * What a walk found: where the picture's own structure ends (null when the
 * walk could not reach that end), and the size its header states (null when
 * the walk could not read one).
 */
export interface PictureStructure {
  end: number | null;
  width: number | null;
  height: number | null;
  /** HEIC and AVIF: the file does not open with an ftyp box that fits in it. */
  malformed?: 'ftyp';
  /** HEIC and AVIF: more top-level boxes than HEIF_MAX_TOP_LEVEL_BOXES_WALKED. */
  tooManyBoxes?: true;
}

export type StructuredPictureKind = 'png' | 'jpeg' | 'webp' | 'avif' | 'heic';

/** The walk for the picture's kind. */
export function pictureStructure(bytes: Uint8Array, kind: StructuredPictureKind): PictureStructure {
  switch (kind) {
    case 'png':
      return pngStructure(bytes);
    case 'jpeg':
      return jpegStructure(bytes);
    case 'webp':
      return webpStructure(bytes);
    case 'avif':
    case 'heic':
      return heifStructure(bytes);
  }
}

/** The pixels a structure states, or null when it states no size. */
export function pixelsOf(structure: PictureStructure): number | null {
  return structure.width !== null && structure.height !== null
    ? structure.width * structure.height
    : null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG chunk type is four ASCII letters. */
function isPngChunkType(bytes: Uint8Array, at: number): boolean {
  for (let i = at; i < at + 4; i += 1) {
    const b = bytes[i] ?? 0;
    if (!((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a))) return false;
  }
  return true;
}

/**
 * PNG: the signature, then chunk after chunk (a length, a type of four
 * letters, the data and a CRC, which is not checked), each inside the file,
 * to the FIRST IEND. The size is the IHDR's. end is null when a chunk does
 * not fit or has no type before IEND, or past IMAGE_MAX_PARTS_WALKED chunks.
 */
export function pngStructure(bytes: Uint8Array): PictureStructure {
  if (bytes.length < 33 || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    return { end: null, width: null, height: null };
  }
  const ihdr = ascii(bytes, 12, 4) === 'IHDR';
  const width = ihdr ? be32(bytes, 16) : null;
  const height = ihdr ? be32(bytes, 20) : null;
  let at = 8;
  for (let parts = 0; parts < IMAGE_MAX_PARTS_WALKED && at + 12 <= bytes.length; parts += 1) {
    const length = be32(bytes, at);
    if (length > 0x7fffffff || !isPngChunkType(bytes, at + 4)) break;
    const next = at + 12 + length;
    if (next > bytes.length) break;
    if (ascii(bytes, at + 4, 4) === 'IEND') return { end: next, width, height };
    at = next;
  }
  return { end: null, width, height };
}

function isFrameMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

/**
 * JPEG: from SOI, segment after segment by its stated length; after a scan
 * header (SOS), its entropy-coded data up to the first byte pair that is a
 * marker (scanDataEnd: not a stuffed zero, not a restart); and so on to the
 * first EOI of the file's own. An end marker INSIDE a segment (the end of
 * the EXIF thumbnail, or of any picture a segment carries) is passed over
 * with that segment. Bytes that are not a marker where one is due are
 * skipped to the next FF, as decoders skip them, and fill bytes before a
 * marker are skipped. The size is the first frame header's. end is null
 * when a segment does not fit, a second SOI or a reserved marker comes first,
 * the file ends first, or past IMAGE_MAX_PARTS_WALKED segments.
 */
export function jpegStructure(bytes: Uint8Array): PictureStructure {
  const len = bytes.length;
  let width: number | null = null;
  let height: number | null = null;
  const unreached = (): PictureStructure => ({ end: null, width, height });
  if (len < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return unreached();
  let at = 2;
  for (let parts = 0; parts < IMAGE_MAX_PARTS_WALKED; parts += 1) {
    if (at >= len) return unreached();
    if (bytes[at] !== 0xff) {
      at = bytes.indexOf(0xff, at);
      if (at === -1) return unreached();
    }
    let m = at + 1;
    while (m < len && bytes[m] === 0xff) m += 1;
    if (m >= len) return unreached();
    const marker = bytes[m]!;
    if (marker === 0xd9) return { end: m + 1, width, height };
    // A stuffed zero or a lone marker outside a scan: nothing to skip.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at = m + 1;
      continue;
    }
    if (marker === 0xd8 || marker < 0xc0) return unreached();
    if (m + 3 > len) return unreached();
    const length = (bytes[m + 1]! << 8) | bytes[m + 2]!;
    const segmentEnd = m + 1 + length;
    if (length < 2 || segmentEnd > len) return unreached();
    if (width === null && isFrameMarker(marker) && length >= 8) {
      height = (bytes[m + 4]! << 8) | bytes[m + 5]!;
      width = (bytes[m + 6]! << 8) | bytes[m + 7]!;
    }
    if (marker === 0xda) {
      at = scanDataEnd(bytes, segmentEnd);
      if (at === -1) return unreached();
    } else {
      at = segmentEnd;
    }
  }
  return unreached();
}

/**
 * The canvas a WebP's first chunk states: VP8X (24-29), VP8L (14-bit sizes
 * after the 0x2F signature at 20) or VP8 (14-bit sizes after the start code
 * at 23), or null when the first chunk is none of these or too short. Moved
 * from lib/image-decode.ts's header read, unchanged.
 */
export function webpCanvasSize(bytes: Uint8Array): Size | null {
  const view = viewOf(bytes);
  const chunk = ascii(bytes, 12, 4);
  let width: number;
  let height: number;
  if (chunk === 'VP8X') {
    if (bytes.length < 30) return null;
    width = 1 + (view.getUint16(24, true) | (bytes[26]! << 16));
    height = 1 + (view.getUint16(27, true) | (bytes[29]! << 16));
  } else if (chunk === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits = view.getUint32(21, true);
    width = 1 + (bits & 0x3fff);
    height = 1 + ((bits >>> 14) & 0x3fff);
  } else if (chunk === 'VP8 ') {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null;
    }
    width = view.getUint16(26, true) & 0x3fff;
    height = view.getUint16(28, true) & 0x3fff;
    if (width < 1 || height < 1) return null;
  } else {
    return null;
  }
  return { width, height };
}

/**
 * WebP: chunk after chunk from byte 12 (a printable type, a little-endian
 * size, the data, and one pad byte after odd data), inside both the RIFF size
 * and the file, to where the chunks stop. That is the picture's end even when
 * the RIFF size states more: what follows the last chunk is not part of the
 * picture, whatever the header says. The size is the first chunk's canvas.
 * end is null when the RIFF size cannot hold the WEBP type and a chunk
 * header, or past IMAGE_MAX_PARTS_WALKED chunks.
 */
export function webpStructure(bytes: Uint8Array): PictureStructure {
  const size = webpCanvasSize(bytes);
  const width = size?.width ?? null;
  const height = size?.height ?? null;
  if (bytes.length < 20) return { end: null, width, height };
  const riffSize = le32(bytes, 4);
  if (riffSize < 12) return { end: null, width, height };
  const limit = Math.min(8 + riffSize, bytes.length);
  let at = 12;
  for (let parts = 0; at + 8 <= limit; parts += 1) {
    if (parts >= IMAGE_MAX_PARTS_WALKED) return { end: null, width, height };
    if (!isPrintableFourCc(bytes, at)) break;
    const length = le32(bytes, at + 4);
    const dataEnd = at + 8 + length;
    if (dataEnd > limit) break;
    at = Math.min(dataEnd + (length & 1), limit);
  }
  return { end: at, width, height };
}

/**
 * HEIC and AVIF: the top-level boxes from byte 0, each read by isoBoxAt.
 * The first must be an ftyp of at most HEIF_FTYP_MAX_BYTES that fits in the
 * file (malformed otherwise); then box after box while the next eight bytes
 * are a header with a printable type that fits. end is where that chain
 * stops: the end of the file, or the first byte that is not a box (zero
 * padding, or anything else). The size is avifCodedSize's over the chain.
 * tooManyBoxes past HEIF_MAX_TOP_LEVEL_BOXES_WALKED.
 */
export function heifStructure(bytes: Uint8Array): PictureStructure {
  const first = isoBoxAt(bytes, 0, bytes.length);
  if (
    !first ||
    first.type !== 'ftyp' ||
    first.end > HEIF_FTYP_MAX_BYTES ||
    first.end - first.body < 8
  ) {
    return { end: null, width: null, height: null, malformed: 'ftyp' };
  }
  let at = first.end;
  let boxes = 1;
  while (at + 8 <= bytes.length && isPrintableFourCc(bytes, at + 4)) {
    const box = isoBoxAt(bytes, at, bytes.length);
    if (!box) break;
    boxes += 1;
    if (boxes > HEIF_MAX_TOP_LEVEL_BOXES_WALKED) {
      return { end: null, width: null, height: null, tooManyBoxes: true };
    }
    at = box.end;
  }
  const coded = avifCodedSize(bytes, at);
  return { end: at, width: coded?.width ?? null, height: coded?.height ?? null };
}
