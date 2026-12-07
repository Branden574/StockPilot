import { crc32, deflateSync, gzipSync } from 'node:zlib';

/**
 * Image bytes for the capped decoder's tests (lib/image-decode.ts): files
 * whose structure does not match what their header says, headers that state
 * more pixels than the decoder takes, and files that look like an image
 * format at a glance but are not one. All are built here from their bytes,
 * so no sample file is kept in the repository.
 *
 * recordingSharp wraps the real sharp for vi.mock('sharp'): it records every
 * call's arguments and refuses, without decoding, any input registered with
 * holdBackFromSharp (every fixture here that states a large size). A test
 * run against code that would hand such a file to sharp therefore fails
 * fast at its own assertion instead of decoding the full size.
 */

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** One PNG chunk with a correct CRC. `declaredLength` states a length other
 *  than the data's own. */
export function pngChunk(type: string, data: Buffer, declaredLength = data.length): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  return Buffer.concat([u32(declaredLength), typeAndData, u32(crc32(typeAndData))]);
}

export function pngIhdr(
  width: number,
  height: number,
  opts: { bitDepth?: number; colourType?: number; interlace?: number } = {},
): Buffer {
  const { bitDepth = 8, colourType = 6, interlace = 0 } = opts;
  return pngChunk(
    'IHDR',
    Buffer.concat([u32(width), u32(height), Buffer.from([bitDepth, colourType, 0, 0, interlace])]),
  );
}

export const PNG_IEND = pngChunk('IEND', Buffer.alloc(0));

/** The zlib data of `height` all-zero RGBA rows `width` pixels wide. */
function rgbaRows(width: number, height: number): Buffer {
  return deflateSync(Buffer.alloc(height * (1 + width * 4)));
}

/** An 8 x 8 RGBA PNG made from its chunks: the control the others differ from. */
export const PNG_8X8 = Buffer.concat([
  PNG_SIGNATURE,
  pngIhdr(8, 8),
  pngChunk('IDAT', rgbaRows(8, 8)),
  PNG_IEND,
]);

/**
 * An 8 x 8 PNG of colour type `colourType` (8 bits) whose rows each start
 * with `filterByte`. A row's first byte names its filter, 0 to 4; png-js
 * (which pdfkit uses to split out a PNG's transparency) throws on any other
 * value inside zlib's callback, where nothing can catch it. A palette PNG
 * gets a PLTE and a tRNS chunk, so pdfkit decodes it too.
 */
export function pngWithRowFilter(colourType: 3 | 4 | 6, filterByte: number): Buffer {
  const channels = { 3: 1, 4: 2, 6: 4 }[colourType];
  const row = Buffer.alloc(1 + 8 * channels);
  row[0] = filterByte;
  const palette =
    colourType === 3
      ? [pngChunk('PLTE', Buffer.alloc(3, 0x80)), pngChunk('tRNS', Buffer.from([0x40]))]
      : [];
  return Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8, { colourType }),
    ...palette,
    pngChunk('IDAT', deflateSync(Buffer.concat(Array<Buffer>(8).fill(row)))),
    PNG_IEND,
  ]);
}

/**
 * PNGs with the PNG signature and a well-formed first IHDR whose chunks do
 * not hold what the header states. None may reach react-pdf unchanged.
 */
export const MALFORMED_PNGS: Readonly<Record<string, Buffer>> = {
  'a chunk whose length runs past the end of the file': Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8),
    pngChunk('zzzz', Buffer.alloc(0), 0xfffffff4),
  ]),
  'an IDAT whose length runs past the end of the file': Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8),
    pngChunk('IDAT', Buffer.alloc(0), 0x7ffffff0),
  ]),
  'an IDAT that is not zlib data': Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8),
    pngChunk('IDAT', Buffer.from('these bytes are not zlib data')),
    PNG_IEND,
  ]),
  'an IHDR of 16000 x 16000 over 16 bytes of data': Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(16000, 16000),
    pngChunk('IDAT', deflateSync(Buffer.alloc(16))),
    PNG_IEND,
  ]),
  'an IHDR of 100000 x 100000 over 16 bytes of data': Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(100_000, 100_000),
    pngChunk('IDAT', deflateSync(Buffer.alloc(16))),
    PNG_IEND,
  ]),
  'a second IHDR after the first': Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8),
    pngIhdr(100_000, 100_000),
    pngChunk('IDAT', rgbaRows(8, 8)),
    PNG_IEND,
  ]),
  'RGBA rows whose filter byte is not a PNG filter': pngWithRowFilter(6, 5),
  'grey and alpha rows whose filter byte is not a PNG filter': pngWithRowFilter(4, 5),
  'palette rows with tRNS whose filter byte is not a PNG filter': pngWithRowFilter(3, 5),
};

/** The zlib data of eight rows of an 8 x 8 image of colour type 4 or 6
 *  (8 bits), each row starting with `filterByte`. */
function alphaRows(colourType: 4 | 6, filterByte: number): Buffer {
  const row = Buffer.alloc(1 + 8 * (colourType === 4 ? 2 : 4));
  row[0] = filterByte;
  return deflateSync(Buffer.concat(Array<Buffer>(8).fill(row)));
}

/**
 * An 8 x 8 PNG of colour type 4 (grey and alpha) or 6 (RGBA) with a tRNS
 * chunk, which the PNG specification does not allow for a colour type that
 * has an alpha channel: libpng (sharp) skips it by its length, while png-js
 * (react-pdf and pdfkit) reads none of its data for these two colour types
 * and goes on to read the chunks inside it. Inside it are four bytes, an
 * IDAT whose rows start with `hiddenFilter` and IEND; after it come the
 * file's own IDAT, with rows of filter 0, and IEND. sharp reads the file's
 * own rows; png-js reads the hidden ones, and on a filter type over 4 throws
 * inside zlib's callback. 125 bytes for colour type 6.
 */
export function pngWithIdatInsideTrns(colourType: 4 | 6, hiddenFilter: number): Buffer {
  const hidden = Buffer.concat([
    Buffer.alloc(4),
    pngChunk('IDAT', alphaRows(colourType, hiddenFilter)),
    PNG_IEND,
  ]);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8, { colourType }),
    pngChunk('tRNS', hidden),
    pngChunk('IDAT', alphaRows(colourType, 0)),
    PNG_IEND,
  ]);
}

/** An 8 x 8 RGBA PNG with one tEXt chunk of `textBytes` bytes: a keyword, a
 *  zero byte and the rest the letter A. png-js reads a tEXt chunk's text with
 *  one function call per byte as its arguments, which past about 110,000
 *  bytes throws a RangeError, and react-pdf then draws nothing. */
export function pngWithText(textBytes: number): Buffer {
  const keyword = Buffer.from('Comment\0', 'latin1');
  return Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(8, 8),
    pngChunk('tEXt', Buffer.concat([keyword, Buffer.alloc(textBytes - keyword.length, 'A')])),
    pngChunk('IDAT', rgbaRows(8, 8)),
    PNG_IEND,
  ]);
}

/**
 * PNGs that sharp reads cleanly but react-pdf's PNG reader (png-js) reads
 * differently, or cannot read, as stored. None may reach react-pdf unchanged;
 * each is re-made by sharp, which drops the chunk png-js misreads.
 */
export const PNGS_PNG_JS_MISREADS: Readonly<Record<string, Buffer>> = {
  'an IDAT and IEND inside the tRNS chunk of an RGBA PNG': pngWithIdatInsideTrns(6, 5),
  'an IDAT and IEND inside the tRNS chunk of a grey and alpha PNG': pngWithIdatInsideTrns(4, 7),
  'a tEXt chunk of 200,000 bytes': pngWithText(200_000),
};

/** A 64 x 64 RGBA PNG whose IDAT inflates to 16 MiB instead of its 16,448
 *  bytes of rows (about 16 KB). sharp reads only the rows the header states. */
export function pngWithOversizedData(): Buffer {
  return Buffer.concat([
    PNG_SIGNATURE,
    pngIhdr(64, 64),
    pngChunk('IDAT', deflateSync(Buffer.alloc(16 * 1024 * 1024), { level: 9 })),
    PNG_IEND,
  ]);
}

/** A three-component 8 x 8 baseline frame header (SOF0). */
const JPEG_SOF0_8X8 = Buffer.from([
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x08, 0x00, 0x08, 0x03, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0,
]);

/** A JPEG of SOI, one APP1 EXIF segment holding a single IFD entry
 *  (orientation, SHORT) that states `count` values, the 8 x 8 frame and EOI. */
export function jpegWithExifEntryCount(count: number): Buffer {
  const tiff = Buffer.concat([
    Buffer.from('MM'),
    Buffer.from([0, 0x2a]),
    u32(8),
    Buffer.from([0, 1]),
    Buffer.from([0x01, 0x12, 0x00, 0x03]),
    u32(count),
    u32(0x00010000),
    u32(0),
  ]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]),
    body,
  ]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, JPEG_SOF0_8X8, Buffer.from([0xff, 0xd9])]);
}

/** JPEGs with an EXIF segment. None may reach react-pdf unchanged. */
export const EXIF_JPEGS: Readonly<Record<string, Buffer>> = {
  'an EXIF entry that states 0xFFFFFFFF values': jpegWithExifEntryCount(0xffffffff),
  'an EXIF entry that states one value': jpegWithExifEntryCount(1),
};

/** One JPEG marker segment: FF, the marker, the length (2 + the data's). */
export function jpegSegment(marker: number, data: Buffer): Buffer {
  const length = data.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, length >> 8, length & 0xff]), data]);
}

/** A scan header (SOS) for the three components of JPEG_SOF0_8X8. */
const JPEG_SOS_3 = jpegSegment(0xda, Buffer.from([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 0x3f, 0]));

/**
 * SOI, the 8 x 8 baseline frame, `segments`, a scan with two bytes of data,
 * and EOI: a file whose markers all read in order, with no tables, so sharp
 * cannot decode it. It has 10 parts in jpegPassesUnchanged's count (SOI, the
 * frame and its 3 components, the scan and its 3, EOI) plus `segments`'.
 */
export function jpegFrameThen(...segments: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    JPEG_SOF0_8X8,
    ...segments,
    JPEG_SOS_3,
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);
}

/** An empty comment segment (COM), four bytes. */
export const JPEG_EMPTY_COMMENT = jpegSegment(0xfe, Buffer.alloc(0));

/** `count` copies of `segment`. */
export function repeated(segment: Buffer, count: number): Buffer {
  return Buffer.concat(Array<Buffer>(count).fill(segment));
}

/**
 * JPEGs whose frame and markers read cleanly up to the frame, but whose
 * segments after it take react-pdf's JPEG reader (jay-peg) far longer than
 * any photo's, or that it reads differently from their stated lengths. A
 * file of 100,000 empty comments holds jay-peg for about 0.1 s each time it
 * is drawn; the 1 MiB one in the tests for about 0.3 to 0.5 s. None may
 * reach react-pdf unchanged.
 */
export const SLOW_TO_PARSE_JPEGS: Readonly<Record<string, Buffer>> = {
  '100,000 empty comment segments after the frame': jpegFrameThen(
    repeated(JPEG_EMPTY_COMMENT, 100_000),
  ),
  'a Huffman table segment of 3,000 empty tables': jpegFrameThen(
    jpegSegment(0xc4, Buffer.alloc(17 * 3000)),
  ),
  'a frame header longer than its components, holding 1,000 comments': Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(
      0xc0,
      Buffer.concat([JPEG_SOF0_8X8.subarray(4), repeated(JPEG_EMPTY_COMMENT, 1000)]),
    ),
    JPEG_SOS_3,
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]),
  '1,000 restart markers outside a scan': jpegFrameThen(
    repeated(jpegSegment(0xd0, Buffer.alloc(0)), 1000),
  ),
  'an arithmetic coding conditioning segment (DAC)': jpegFrameThen(
    jpegSegment(0xcc, Buffer.from([0x00, 0x10])),
  ),
};

function box(type: string, ...contents: Buffer[]): Buffer {
  const body = Buffer.concat(contents);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]);
}

/** A full box: version 0 and no flags before the contents. */
function fullBox(type: string, ...contents: Buffer[]): Buffer {
  return box(type, u32(0), ...contents);
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
}

/** Bits written most significant first, then AV1's trailing bits (a one,
 *  then zeros to the byte's end). */
class BitWriter {
  private readonly bits: number[] = [];
  put(value: number, count: number): this {
    for (let i = count - 1; i >= 0; i -= 1) this.bits.push(Math.floor(value / 2 ** i) % 2);
    return this;
  }
  bytes(): Buffer {
    const bits = [...this.bits, 1];
    while (bits.length % 8 !== 0) bits.push(0);
    const out = Buffer.alloc(bits.length / 8);
    bits.forEach((bit, i) => {
      if (bit) out[i >> 3]! |= 0x80 >> (i & 7);
    });
    return out;
  }
}

/** Options for av1SequenceHeader. */
export interface SequenceHeaderOptions {
  /** A full header (not the reduced still-picture form), as video encoders
   *  write. Implied by the options below. */
  full?: boolean;
  /** Timing information whose num_ticks_per_picture_minus_1 is 0 written
   *  with this many leading zero bits (a variable-length number). */
  timingLeadingZeros?: number;
  /** A decoder model, its delay fields of this many bits. */
  decoderModelDelayBits?: number;
  /** This many operating points (default 1). */
  operatingPoints?: number;
  /** An initial display delay for each operating point. */
  displayDelay?: boolean;
}

/**
 * An AV1 sequence header OBU's payload for 8-bit 4:2:0 pictures of at most
 * `width` x `height` (AV1 specification, section 5.5.1): by default the
 * reduced still-picture header sharp's encoder writes, or a full one.
 */
export function av1SequenceHeader(
  width: number,
  height: number,
  opts: SequenceHeaderOptions = {},
): Buffer {
  const w = new BitWriter();
  const full =
    opts.full ||
    opts.timingLeadingZeros !== undefined ||
    opts.decoderModelDelayBits !== undefined ||
    (opts.operatingPoints ?? 1) > 1 ||
    opts.displayDelay === true;
  w.put(0, 3)
    .put(1, 1)
    .put(full ? 0 : 1, 1); // profile 0, still picture, reduced
  if (!full) {
    w.put(31, 5); // seq_level_idx: no level stated
  } else {
    const timing = opts.timingLeadingZeros !== undefined;
    const model = opts.decoderModelDelayBits !== undefined;
    w.put(timing ? 1 : 0, 1);
    if (timing) {
      w.put(1, 32).put(30, 32).put(1, 1); // display tick, time scale, equal interval
      // uvlc of 0: the leading zeros, the one that ends them, as many value bits.
      w.put(0, opts.timingLeadingZeros!).put(1, 1).put(0, opts.timingLeadingZeros!);
      w.put(model ? 1 : 0, 1);
      if (model)
        w.put(opts.decoderModelDelayBits! - 1, 5)
          .put(1, 32)
          .put(4, 5)
          .put(4, 5);
    }
    w.put(opts.displayDelay ? 1 : 0, 1);
    const points = opts.operatingPoints ?? 1;
    w.put(points - 1, 5);
    for (let i = 0; i < points; i += 1) {
      w.put(points > 1 ? 0x101 + i : 0, 12)
        .put(8, 5)
        .put(0, 1); // idc, level 4.0, tier
      if (model)
        w.put(1, 1)
          .put(0, opts.decoderModelDelayBits!)
          .put(0, opts.decoderModelDelayBits!)
          .put(0, 1);
      if (opts.displayDelay) w.put(1, 1).put(0, 4);
    }
  }
  w.put(15, 4)
    .put(15, 4)
    .put(width - 1, 16)
    .put(height - 1, 16);
  if (full) w.put(0, 1); // frame_id_numbers_present_flag
  w.put(0, 3); // 128 x 128 superblocks, filter intra, intra edge filter
  // A full header's inter tools off, no order hints, screen content tools
  // and integer motion vectors chosen per frame.
  if (full) w.put(0, 5).put(1, 1).put(1, 1);
  w.put(0, 3); // superres, CDEF, loop restoration
  w.put(0, 1).put(0, 1).put(0, 1).put(0, 1).put(0, 2).put(0, 1); // 8-bit colour, 4:2:0
  w.put(0, 1); // film grain
  return w.bytes();
}

/** One AV1 OBU (open bitstream unit) of `type` with its size field: a header
 *  byte, the size as leb128, and `payload`: by default one zero byte, or for
 *  a sequence header that of a 64 x 64 still picture. */
export function obu(
  type: number,
  payload: Buffer = type === 1 ? av1SequenceHeader(64, 64) : Buffer.alloc(1),
): Buffer {
  const size: number[] = [];
  let n = payload.length;
  do {
    size.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0));
    n >>>= 7;
  } while (n > 0);
  return Buffer.concat([Buffer.from([(type << 3) | 0x02, ...size]), payload]);
}

/** The AV1 OBU types the tests build. */
export const OBU = {
  sequenceHeader: 1,
  temporalDelimiter: 2,
  frameHeader: 3,
  tileGroup: 4,
  metadata: 5,
  frame: 6,
  redundantFrameHeader: 7,
  padding: 15,
} as const;

/** A sequence header for pictures of at most `width` x `height` and one
 *  frame of one zero byte: AV1 data whose OBUs read as one picture's, which
 *  no decoder can decode. */
export function av1StandIn(width: number, height: number): Buffer {
  return Buffer.concat([obu(OBU.sequenceHeader, av1SequenceHeader(width, height)), obu(OBU.frame)]);
}

/** av1StandIn of 64 x 64. */
export const AV1_STAND_IN = av1StandIn(64, 64);

/**
 * An AVIF's boxes, as sharp's encoder lays them out, for one item coded at
 * `coded` (its ispe) and, given `crop`, a clean aperture (clap) of that size
 * at its centre. The item's data in mdat is av1StandIn, so sharp can read
 * the header but never decode it.
 */
export function avifBoxes(coded: [number, number], crop?: [number, number]): Buffer {
  const properties = [
    box('av1C', Buffer.from([0x81, 0x3f, 0x02, 0x00])),
    fullBox('ispe', u32(coded[0]), u32(coded[1])),
    fullBox('pixi', Buffer.from([3, 8, 8, 8])),
    ...(crop
      ? [box('clap', u32(crop[0]), u32(1), u32(crop[1]), u32(1), u32(0), u32(1), u32(0), u32(1))]
      : []),
  ];
  // av1C and clap are essential (0x80) to the item; ispe and pixi are not.
  const associations = properties.map((_, i) => (i === 0 || i === 3 ? 0x80 : 0) | (i + 1));
  const data = av1StandIn(...coded);
  const meta = (dataAt: number) =>
    fullBox(
      'meta',
      fullBox('hdlr', u32(0), Buffer.from('pict', 'latin1'), Buffer.alloc(13)),
      fullBox('pitm', u16(1)),
      fullBox(
        'iloc',
        Buffer.from([0x44, 0x40]),
        u16(1),
        u16(1),
        u16(0),
        u32(dataAt),
        u16(1),
        u32(0),
        u32(data.length),
      ),
      fullBox(
        'iinf',
        u16(1),
        box('infe', Buffer.from([2, 0, 0, 0]), u16(1), u16(0), Buffer.from('av01\0', 'latin1')),
      ),
      box(
        'iprp',
        box('ipco', ...properties),
        fullBox('ipma', u32(1), u16(1), Buffer.from([associations.length, ...associations])),
      ),
    );
  const ftyp = box(
    'ftyp',
    Buffer.from('avif', 'latin1'),
    u32(0),
    Buffer.from('mif1avifmiaf', 'latin1'),
  );
  const dataAt = ftyp.length + meta(0).length + 8;
  return Buffer.concat([ftyp, meta(dataAt), box('mdat', data)]);
}

/** An AVIF coded at 8192 x 8192 (four times the decoder's AVIF cap) with a
 *  64 x 64 crop: sharp sees 64 x 64, and libheif would decode 8192 x 8192 (a
 *  file like it with real AV1 data took 1.1 GB of memory). */
export const AVIF_8192_CROPPED_TO_64 = avifBoxes([8192, 8192], [64, 64]);

export interface DerivedAvifOptions {
  /** A grid of `rows` x `columns` tiles, or an overlay (iovl) of one tile at
   *  the canvas's top left corner. */
  type: 'grid' | 'iovl';
  rows?: number;
  columns?: number;
  /** Every tile's coded size (its ispe). */
  tile: [number, number];
  /** The size the derived item's own data states: a grid's output size, an
   *  overlay's canvas. libheif makes an image of this size. */
  output: [number, number];
  /** The derived item's own ispe, or null for none. */
  ispe: [number, number] | null;
  /** Where the derived item's data is: the idat box inside meta
   *  (construction method 1, as libavif writes it) or mdat (method 0, a
   *  file offset). Default idat. */
  dataIn?: 'idat' | 'mdat';
  /** The sizes in 32 bits (flags bit 0) rather than 16. Default false. */
  wide?: boolean;
  /** Item ids in 32 bits: pitm, iref and ipma version 1, iinf version 1,
   *  infe version 3, iloc version 2. Default false (16 bits). */
  ids32?: boolean;
  /** ipma's property indexes in 15 bits (flags bit 0) rather than 7. */
  ipmaWide?: boolean;
  /** Each extent's offset in iloc's base offset, the extent's own 0. */
  ilocBase?: boolean;
  /** Zero bytes in idat before the derived item's data, so its offset (or
   *  base offset, with `ilocBase`) is not 0. Default 0. */
  idatPad?: number;
  /** An overlay's fill colour: red, green, blue and alpha, 16 bits each.
   *  Default all 0xffff. */
  fill?: [number, number, number, number];
  /** One tile's AV1 configuration (av1C contents) and coded data, each tile
   *  holding its own copy of the data. Default av1StandIn, so the file can
   *  never be decoded. */
  tileData?: { av1C: Buffer; data: Buffer };
}

/** A u16 or u32 per `wide`. */
function sized(n: number, wide: boolean): Buffer {
  return wide ? u32(n) : u16(n);
}

/**
 * An AVIF whose primary item is a derived image (ISO/IEC 23008-12): a grid
 * of AV1 tiles, or an overlay of one, laid out as libavif writes one (ftyp,
 * then meta with hdlr, pitm, iloc version 1, iinf, iref dimg, iprp and
 * idat, then mdat), each tile with its own copy of the data. libheif makes
 * the derived image at the size its data states, not at its ispe. With
 * `tileData` from a real AV1 image the file decodes; with the default
 * stand-in it never can.
 */
export function avifDerivedBoxes(opts: DerivedAvifOptions): Buffer {
  const { type, tile, output, ispe, dataIn = 'idat', wide = false } = opts;
  const { ids32 = false, ipmaWide = false, ilocBase = false, idatPad = 0 } = opts;
  const fill = opts.fill ?? [0xffff, 0xffff, 0xffff, 0xffff];
  const id = (n: number) => sized(n, ids32);
  const version = (v: number) => Buffer.from([v, 0, 0, 0]);
  const rows = type === 'grid' ? (opts.rows ?? 1) : 1;
  const columns = type === 'grid' ? (opts.columns ?? 1) : 1;
  const tiles = rows * columns;
  const derivedId = tiles + 1;
  const tileData = opts.tileData ?? {
    av1C: Buffer.from([0x81, 0x3f, 0x02, 0x00]),
    data: av1StandIn(...tile),
  };
  const flags = wide ? 1 : 0;
  const payload =
    type === 'grid'
      ? Buffer.concat([
          Buffer.from([0, flags, rows - 1, columns - 1]),
          sized(output[0], wide),
          sized(output[1], wide),
        ])
      : Buffer.concat([
          Buffer.from([0, flags]),
          ...fill.map(u16),
          sized(output[0], wide),
          sized(output[1], wide),
          sized(0, wide),
          sized(0, wide),
        ]);
  const tileIds = Array.from({ length: tiles }, (_, i) => i + 1);
  // ipco: 1 av1C, 2 the tiles' ispe, 3 pixi, 4 the derived item's ispe.
  const properties = [
    box('av1C', tileData.av1C),
    fullBox('ispe', u32(tile[0]), u32(tile[1])),
    fullBox('pixi', Buffer.from([3, 8, 8, 8])),
    ...(ispe ? [fullBox('ispe', u32(ispe[0]), u32(ispe[1]))] : []),
  ];
  /** An item's property associations: [essential, index] each. */
  const associations = (list: Array<[boolean, number]>) =>
    Buffer.concat([
      Buffer.from([list.length]),
      ...list.map(([essential, index]) =>
        ipmaWide
          ? u16((essential ? 0x8000 : 0) | index)
          : Buffer.from([(essential ? 0x80 : 0) | index]),
      ),
    ]);
  const ipmaEntries = [
    ...tileIds.map((n) =>
      Buffer.concat([
        id(n),
        associations([
          [true, 1],
          [false, 2],
          [false, 3],
        ]),
      ]),
    ),
    Buffer.concat([
      id(derivedId),
      associations(
        ispe
          ? [
              [false, 4],
              [false, 3],
            ]
          : [[false, 3]],
      ),
    ]),
  ];
  const ilocEntry = (n: number, method: number, offset: number, length: number) =>
    Buffer.concat([
      id(n),
      u16(method),
      u16(0),
      ...(ilocBase ? [u32(offset), u16(1), u32(0)] : [u16(1), u32(offset)]),
      u32(length),
    ]);
  const meta = (mdatAt: number) => {
    const payloadAt = dataIn === 'idat' ? idatPad : mdatAt + 8 + tiles * tileData.data.length;
    return fullBox(
      'meta',
      fullBox('hdlr', u32(0), Buffer.from('pict', 'latin1'), Buffer.alloc(13)),
      box('pitm', version(ids32 ? 1 : 0), id(derivedId)),
      box(
        'iloc',
        version(ids32 ? 2 : 1),
        Buffer.from([0x44, ilocBase ? 0x40 : 0x00]),
        id(tiles + 1),
        ...tileIds.map((n) =>
          ilocEntry(n, 0, mdatAt + 8 + (n - 1) * tileData.data.length, tileData.data.length),
        ),
        ilocEntry(derivedId, dataIn === 'idat' ? 1 : 0, payloadAt, payload.length),
      ),
      box(
        'iinf',
        version(ids32 ? 1 : 0),
        id(tiles + 1),
        ...[...tileIds, derivedId].map((n) =>
          box(
            'infe',
            version(ids32 ? 3 : 2),
            id(n),
            u16(0),
            Buffer.from(n === derivedId ? type : 'av01', 'latin1'),
            Buffer.from([0]),
          ),
        ),
      ),
      box(
        'iref',
        version(ids32 ? 1 : 0),
        box('dimg', id(derivedId), u16(tiles), ...tileIds.map((n) => id(n))),
      ),
      box(
        'iprp',
        box('ipco', ...properties),
        box(
          'ipma',
          Buffer.from([ids32 ? 1 : 0, 0, 0, ipmaWide ? 1 : 0]),
          u32(ipmaEntries.length),
          ...ipmaEntries,
        ),
      ),
      ...(dataIn === 'idat' ? [box('idat', Buffer.alloc(idatPad), payload)] : []),
    );
  };
  const ftyp = box(
    'ftyp',
    Buffer.from('avif', 'latin1'),
    u32(0),
    Buffer.from('mif1avifmiaf', 'latin1'),
  );
  const mdatAt = ftyp.length + meta(0).length;
  const mdat = box(
    'mdat',
    ...tileIds.map(() => tileData.data),
    ...(dataIn === 'mdat' ? [payload] : []),
  );
  return Buffer.concat([ftyp, meta(mdatAt), mdat]);
}

/**
 * AVIFs whose primary item is a grid or an overlay whose own data states a
 * far larger image than any ispe in the file. libheif 1.23 (sharp 0.35)
 * makes the image at the size the data states before it reads a tile, so
 * the file's largest ispe does not bound the decode: with real AV1 tiles the
 * first took 1.06 GB of memory and the overlay 0.87 GB (the reviewer's
 * measurement), with the decode failing only afterwards.
 */
export const OVERSIZED_DERIVED_AVIFS: Readonly<Record<string, Buffer>> = {
  'a grid of 64 tiles of 2048 x 2048 making 16384 x 16384, its ispe 4096 x 4096': avifDerivedBoxes({
    type: 'grid',
    rows: 8,
    columns: 8,
    tile: [2048, 2048],
    output: [16384, 16384],
    ispe: [4096, 4096],
  }),
  'a grid of 64 tiles of 1024 x 1024 making 8192 x 8192, its ispe 64 x 64': avifDerivedBoxes({
    type: 'grid',
    rows: 8,
    columns: 8,
    tile: [1024, 1024],
    output: [8192, 8192],
    ispe: [64, 64],
  }),
  'an overlay of one 512 x 512 tile on a 16000 x 16000 canvas, its ispe 512 x 512':
    avifDerivedBoxes({ type: 'iovl', tile: [512, 512], output: [16000, 16000], ispe: [512, 512] }),
  // Its fill colour's green and blue are where a grid states its output
  // size, so read as a grid it is a 64 x 64 one: only the overlay rule
  // refuses it.
  'an overlay on a 16000 x 16000 canvas whose fill colour reads as a 64 x 64 grid, its ispe 64 x 64':
    avifDerivedBoxes({
      type: 'iovl',
      tile: [64, 64],
      output: [16000, 16000],
      ispe: [64, 64],
      fill: [0, 64, 64, 0xffff],
    }),
};

/**
 * `avif` with the meta box of `first` (default a plain 64 x 64 AVIF) put
 * before its own, both right after ftyp. libheif 1.23 (sharp 0.35) reads the
 * LAST top-level meta, so a decoder reading the first one would see 64 x 64
 * and pass a file libheif decodes at `avif`'s size. `avif`'s offsets into
 * mdat are not moved, so the file is never decoded here.
 */
export function avifWithAFirstMeta(avif: Buffer, first: Buffer = avifBoxes([64, 64])): Buffer {
  const metaAt = (b: Buffer) => b.readUInt32BE(0);
  const firstAt = metaAt(first);
  if (first.toString('latin1', firstAt + 4, firstAt + 8) !== 'meta') throw new Error('no meta');
  const firstMeta = first.subarray(firstAt, firstAt + first.readUInt32BE(firstAt));
  return Buffer.concat([avif.subarray(0, metaAt(avif)), firstMeta, avif.subarray(metaAt(avif))]);
}

/** Each AVIF the decoder refuses on its own, behind a first meta box that
 *  reads as a plain 64 x 64 image. */
export const AVIFS_BEHIND_A_FIRST_META: Readonly<Record<string, Buffer>> = Object.fromEntries(
  Object.entries({
    'an AVIF coded at 8192 x 8192 and cropped to 64 x 64': AVIF_8192_CROPPED_TO_64,
    ...OVERSIZED_DERIVED_AVIFS,
  }).map(([label, avif]) => [label, avifWithAFirstMeta(avif)]),
);

/**
 * An AVIF of `grids` grid items, each with a 1 x 1 ispe and the same 1 x 1
 * grid data in idat, and each with `associations` property associations in
 * ipma, its ispe last. Every size in it is 1 x 1. A decoder that walks iloc
 * and ipma again for each grid reads about grids x grids x associations
 * fields: 1024 grids of 255 associations is a 302 KB file.
 */
export function avifOfManyGrids(grids: number, associations: number): Buffer {
  const ids = Array.from({ length: grids }, (_, i) => i + 1);
  const gridData = Buffer.from([0, 0, 0, 0, 0, 1, 0, 1]);
  const meta = fullBox(
    'meta',
    fullBox('hdlr', u32(0), Buffer.from('pict', 'latin1'), Buffer.alloc(13)),
    fullBox('pitm', u16(1)),
    box(
      'iloc',
      Buffer.from([1, 0, 0, 0, 0x44, 0x00]),
      u16(grids),
      ...ids.map((n) => Buffer.concat([u16(n), u16(1), u16(0), u16(1), u32(0), u32(8)])),
    ),
    fullBox(
      'iinf',
      u16(grids),
      ...ids.map((n) =>
        box('infe', Buffer.from([2, 0, 0, 0]), u16(n), u16(0), Buffer.from('grid\0', 'latin1')),
      ),
    ),
    box(
      'iprp',
      box('ipco', fullBox('ispe', u32(1), u32(1))),
      fullBox(
        'ipma',
        u32(grids),
        ...ids.map((n) =>
          Buffer.concat([
            u16(n),
            Buffer.from([associations]),
            Buffer.alloc(associations - 1),
            Buffer.from([1]),
          ]),
        ),
      ),
    ),
    box('idat', gridData),
  );
  const ftyp = box(
    'ftyp',
    Buffer.from('avif', 'latin1'),
    u32(0),
    Buffer.from('mif1avifmiaf', 'latin1'),
  );
  return Buffer.concat([ftyp, meta]);
}

/** The av1C contents and the coded data of a single-item AVIF made by
 *  sharp, for avifDerivedBoxes' tiles. */
export function av1TileOf(avif: Buffer): { av1C: Buffer; data: Buffer } {
  const boxAt = (type: string) => avif.indexOf(Buffer.from(type, 'latin1')) - 4;
  const contents = (at: number) => avif.subarray(at + 8, at + avif.readUInt32BE(at));
  return { av1C: contents(boxAt('av1C')), data: contents(boxAt('mdat')) };
}

/** The boxes that exactly fill `start` to `end` of `b` (32-bit sizes). */
function boxesIn(b: Buffer, start: number, end: number) {
  const out: Array<{ type: string; body: number; end: number }> = [];
  for (let at = start; at + 8 <= end;) {
    const size = b.readUInt32BE(at) || end - at;
    out.push({ type: b.toString('latin1', at + 4, at + 8), body: at + 8, end: at + size });
    at += size;
  }
  return out;
}

/** One AV1 picture item of an AVIF: its av1C contents, its coded data and
 *  its ispe size. */
export interface Av1Part {
  av1C: Buffer;
  data: Buffer;
  size: [number, number];
  /** Its pixi property box, when the file had one. */
  pixi?: Buffer;
}

/**
 * The primary item of an AVIF sharp made, and its alpha item when it has
 * one, read from the file's iloc, ipco and ipma (sharp writes one extent per
 * item, offsets in the file).
 */
export function avifPartsOf(avif: Buffer): { primary: Av1Part; alpha?: Av1Part } {
  const top = boxesIn(avif, 0, avif.length);
  const meta = top.find((x) => x.type === 'meta')!;
  const inMeta = boxesIn(avif, meta.body + 4, meta.end);
  const one = (type: string, list = inMeta) => list.find((x) => x.type === type)!;
  const pitm = one('pitm');
  const primaryId = avif.readUInt16BE(pitm.body + 4);
  const iloc = one('iloc');
  const version = avif[iloc.body]!;
  const sizes = avif.readUInt16BE(iloc.body + 4);
  const [offsetSize, lengthSize, baseSize] = [sizes >> 12, (sizes >> 8) & 0xf, (sizes >> 4) & 0xf];
  const indexSize = version > 0 ? sizes & 0xf : 0;
  let at = iloc.body + 6;
  const read = (n: number) => {
    const v =
      n === 0 ? 0 : n === 2 ? avif.readUInt16BE(at) : avif.readUInt32BE(at + (n === 8 ? 4 : 0));
    at += n;
    return v;
  };
  const data = new Map<number, Buffer>();
  for (let i = 0, count = read(2); i < count; i += 1) {
    const id = read(2);
    if (version > 0) read(2);
    read(2);
    const base = read(baseSize);
    read(2);
    read(indexSize);
    const offset = read(offsetSize);
    const length = read(lengthSize);
    data.set(id, avif.subarray(base + offset, base + offset + length));
  }
  const iprp = one('iprp');
  const inIprp = boxesIn(avif, iprp.body, iprp.end);
  const ipco = one('ipco', inIprp);
  const props = boxesIn(avif, ipco.body, ipco.end);
  const ipma = one('ipma', inIprp);
  const wide = (avif[ipma.body + 3]! & 1) === 1;
  at = ipma.body + 4;
  const parts = new Map<number, Partial<Av1Part> & { alpha?: boolean }>();
  for (let i = 0, count = read(4); i < count; i += 1) {
    const id = read(avif[ipma.body] === 0 ? 2 : 4);
    const part: Partial<Av1Part> & { alpha?: boolean } = { data: data.get(id) };
    for (let j = 0, n = avif[at++]!; j < n; j += 1) {
      const index = wide ? read(2) & 0x7fff : avif[at++]! & 0x7f;
      const p = props[index - 1]!;
      if (p.type === 'av1C') part.av1C = avif.subarray(p.body, p.end);
      if (p.type === 'ispe')
        part.size = [avif.readUInt32BE(p.body + 4), avif.readUInt32BE(p.body + 8)];
      if (p.type === 'auxC') part.alpha = true;
      if (p.type === 'pixi') part.pixi = avif.subarray(p.body - 8, p.end);
    }
    parts.set(id, part);
  }
  const done = (p: Partial<Av1Part> | undefined) => p as Av1Part;
  const alpha = [...parts.entries()].find(([id, p]) => id !== primaryId && p.alpha)?.[1];
  return { primary: done(parts.get(primaryId)), ...(alpha ? { alpha: done(alpha) } : {}) };
}

/** Bits read most significant first from `bytes`, from bit `at`. */
class BitReader {
  constructor(
    private readonly bytes: Buffer,
    public at = 0,
  ) {}
  get(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i += 1, this.at += 1) {
      value = value * 2 + ((this.bytes[this.at >> 3]! >> (7 - (this.at & 7))) & 1);
    }
    return value;
  }
}

/** The OBUs of AV1 data that each carry their size: type, payload. */
function obusOf(data: Buffer): Array<{ type: number; payload: Buffer }> {
  const out: Array<{ type: number; payload: Buffer }> = [];
  for (let at = 0; at < data.length;) {
    const header = data[at]!;
    let p = at + 1 + ((header >> 2) & 1);
    let size = 0;
    for (let i = 0; ; i += 1) {
      const byte = data[p++]!;
      size += (byte & 0x7f) * 2 ** (7 * i);
      if ((byte & 0x80) === 0) break;
    }
    out.push({ type: (header >> 3) & 0x0f, payload: data.subarray(p, p + size) });
    at = p + size;
  }
  return out;
}

/** The index of the last one bit of a payload that ends in trailing bits. */
function trailingOneAt(payload: Buffer): number {
  let last = payload.length - 1;
  while (payload[last] === 0) last -= 1;
  let bit = 7;
  while (((payload[last]! >> (7 - bit)) & 1) === 0) bit -= 1;
  return last * 8 + bit;
}

/**
 * The AV1 data of `part` (a still picture sharp encoded: a reduced
 * still-picture sequence header and one key frame) re-written in the full
 * form video encoders use, whose frame header may state its own size: a
 * sequence header allowing frames of at most `sequenceMax`, and the frame
 * stating `frame` (frame_size_override_flag). Every other field and the
 * coded tiles are kept bit for bit; frame ids are switched on so that the
 * frame header stays a whole number of bytes. The av1C keeps no
 * configuration OBUs.
 */
export function av1PartWithFrameSize(
  part: Av1Part,
  sequenceMax: [number, number],
  frame: [number, number],
): Av1Part {
  const obus = obusOf(part.data);
  const seq = obus.find((o) => o.type === OBU.sequenceHeader)!.payload;
  const frameObu = obus.find((o) => o.type === OBU.frame)!.payload;
  const sr = new BitReader(seq);
  sr.get(3);
  if (sr.get(1) !== 1 || sr.get(1) !== 1) throw new Error('needs a reduced still-picture header');
  const level = sr.get(5);
  const widthBits = sr.get(4) + 1;
  const heightBits = sr.get(4) + 1;
  sr.get(widthBits);
  sr.get(heightBits);
  const tools = sr.get(3); // 128 x 128 superblocks, filter intra, intra edge filter
  const superres = sr.get(1);
  if (superres) throw new Error('needs a picture coded without superres');
  const rest = new BitReader(seq, sr.at);

  // The frame header as the reduced form reads it, up to the frame size.
  const fr = new BitReader(frameObu);
  const disableCdfUpdate = fr.get(1);
  const screenContent = fr.get(1);
  const integerMv = screenContent ? fr.get(1) : -1;
  // Frame ids of `idLength` bits keep the inserted bits a whole number of bytes:
  // 4 (frame type and show flags) + ids + 1 (override) + 32 (size) + 1 when
  // the end-of-frame CDF update flag must be written.
  const extra = 4 + 1 + 32 + (disableCdfUpdate ? 0 : 1);
  const idLength = ((8 - (extra % 8)) % 8) + 8;
  const w = new BitWriter();
  w.put(seq[0]! >> 5, 3)
    .put(1, 1)
    .put(0, 1); // profile, still picture, full header
  w.put(0, 1).put(0, 1).put(0, 5); // no timing, no display delay, one operating point
  w.put(0, 12).put(level, 5);
  if (level > 7) w.put(0, 1);
  w.put(15, 4)
    .put(15, 4)
    .put(sequenceMax[0] - 1, 16)
    .put(sequenceMax[1] - 1, 16);
  // Frame ids: delta_frame_id_length_minus_2, additional_frame_id_length_minus_1.
  w.put(1, 1)
    .put(idLength - 3, 4)
    .put(0, 3);
  w.put(tools, 3);
  w.put(0, 5).put(1, 1).put(1, 1); // no inter tools or order hints; tools chosen per frame
  w.put(superres, 1);
  for (const end = trailingOneAt(seq); rest.at < end;) w.put(rest.get(1), 1);
  const newSeq = w.bytes();

  const f = new BitWriter();
  f.put(0, 1).put(0, 2).put(1, 1); // not an existing frame, a key frame, shown
  f.put(disableCdfUpdate, 1).put(screenContent, 1);
  if (integerMv !== -1) f.put(integerMv, 1);
  f.put(0, idLength).put(1, 1); // current_frame_id, frame_size_override_flag
  f.put(frame[0] - 1, 16).put(frame[1] - 1, 16);
  const renderDifferent = fr.get(1);
  f.put(renderDifferent, 1);
  if (renderDifferent) f.put(fr.get(32), 32);
  if (screenContent) f.put(fr.get(1), 1); // allow_intrabc
  if (!disableCdfUpdate) f.put(1, 1); // disable_frame_end_update_cdf, as the reduced form implies
  const tail = frameObu.length * 8 - fr.at;
  for (let i = 0; i < tail; i += 1) f.put(fr.get(1), 1);
  const bits = f.bytes();
  // f.bytes() appends trailing bits; the frame OBU's own end is already aligned.
  const newFrame = bits.subarray(0, (frameObu.length * 8 + extra + idLength) / 8);
  return {
    av1C: part.av1C.subarray(0, 4),
    data: Buffer.concat([obu(OBU.sequenceHeader, newSeq), obu(OBU.frame, newFrame)]),
    size: part.size,
    ...(part.pixi ? { pixi: part.pixi } : {}),
  };
}

/** Property boxes for avifOf. */
export const avifProperty = {
  av1C: (config: Buffer = Buffer.alloc(0), head: Buffer = Buffer.from([0x81, 0x3f, 0x02, 0x00])) =>
    box('av1C', head, config),
  ispe: (width: number, height: number) => fullBox('ispe', u32(width), u32(height)),
  pixi: () => fullBox('pixi', Buffer.from([3, 8, 8, 8])),
  alpha: () =>
    fullBox('auxC', Buffer.from('urn:mpeg:mpegB:cicp:systems:auxiliary:alpha\0', 'latin1')),
  irot: (quarterTurns: number) => box('irot', Buffer.from([quarterTurns])),
  imir: (axis: number) => box('imir', Buffer.from([axis])),
  clap: (width: number, height: number) =>
    box('clap', u32(width), u32(1), u32(height), u32(1), u32(0), u32(1), u32(0), u32(1)),
  colrProfile: (profile: Buffer) => box('colr', Buffer.from('prof', 'latin1'), profile),
};

/** One item of an AVIF made by avifOf. */
export interface AvifItemLayout {
  id: number;
  type: string;
  /** The item's data; not stored again when `sameDataAs` is set. */
  data: Buffer;
  /** Property boxes, in order; the same box twice is associated twice. */
  properties?: Buffer[];
  /** Data in idat (construction method 1) rather than mdat. */
  inIdat?: boolean;
  /** The extent of this other item's data instead of its own. */
  sameDataAs?: number;
  /** The data split into this many extents. Default 1. */
  extents?: number;
  /** One extent of length 0 (where an editor removed the data). */
  emptyExtent?: boolean;
  /** The extent moved this many bytes on from where its data is. */
  extentShift?: number;
  /** A mime item's content type and content encoding. */
  contentType?: string;
  contentEncoding?: string;
}

/** An AVIF's items, references and any boxes after mdat, for avifOf. */
export interface AvifLayout {
  primary: number;
  items: AvifItemLayout[];
  references?: Array<{ type: string; from: number; to: number[] }>;
  /** Top-level boxes after mdat. */
  after?: Buffer[];
  /** Boxes at the end of meta (a grpl). */
  inMeta?: Buffer[];
}

/**
 * An AVIF laid out as libavif writes one: ftyp, then meta (hdlr, pitm, iloc
 * version 1, iinf of version 2 entries, iref, iprp, idat), then mdat with
 * every item's data that is not in idat, one after another. Every distinct
 * property box goes into ipco once, in the order items first name it.
 */
export function avifOf(layout: AvifLayout): Buffer {
  const properties: Buffer[] = [];
  const indexOf = (p: Buffer) => {
    let i = properties.findIndex((q) => q.equals(p));
    if (i === -1) i = properties.push(p) - 1;
    return i + 1;
  };
  const associations = layout.items.map((item) => (item.properties ?? []).map(indexOf));
  const wide = properties.length > 127;
  const idatData = Buffer.concat(
    layout.items.filter((i) => i.inIdat && i.sameDataAs === undefined).map((i) => i.data),
  );
  const mdatData = Buffer.concat(
    layout.items.filter((i) => !i.inIdat && i.sameDataAs === undefined).map((i) => i.data),
  );
  const meta = (mdatAt: number) => {
    const placed = new Map<number, number>();
    let inIdat = 0;
    let inMdat = mdatAt + 8;
    for (const item of layout.items) {
      if (item.sameDataAs !== undefined) continue;
      placed.set(item.id, item.inIdat ? inIdat : inMdat);
      if (item.inIdat) inIdat += item.data.length;
      else inMdat += item.data.length;
    }
    const ilocEntries = layout.items.map((item) => {
      const source = layout.items.find((i) => i.id === (item.sameDataAs ?? item.id))!;
      const start = placed.get(source.id)!;
      const n = item.extents ?? 1;
      const piece = Math.ceil(source.data.length / n);
      const extents = Array.from({ length: n }, (_, k) => {
        const from = Math.min(k * piece, source.data.length);
        const to = Math.min(from + piece, source.data.length);
        const length = item.emptyExtent ? 0 : Math.max(to - from, 1);
        return Buffer.concat([u32(start + from + (item.extentShift ?? 0)), u32(length)]);
      });
      return Buffer.concat([u16(item.id), u16(source.inIdat ? 1 : 0), u16(0), u16(n), ...extents]);
    });
    const infe = (item: AvifItemLayout) =>
      box(
        'infe',
        Buffer.from([2, 0, 0, 0]),
        u16(item.id),
        u16(0),
        Buffer.from(item.type, 'latin1'),
        Buffer.from([0]),
        ...(item.type === 'mime'
          ? [
              Buffer.from(`${item.contentType ?? 'application/rdf+xml'}\0`, 'latin1'),
              ...(item.contentEncoding !== undefined
                ? [Buffer.from(`${item.contentEncoding}\0`, 'latin1')]
                : []),
            ]
          : []),
      );
    const ipmaEntries = layout.items
      .map((item, i) => ({ item, list: associations[i]! }))
      .filter(({ list }) => list.length > 0)
      .map(({ item, list }) =>
        Buffer.concat([
          u16(item.id),
          Buffer.from([list.length]),
          ...list.map((index) => (wide ? u16(index) : Buffer.from([index]))),
        ]),
      );
    return fullBox(
      'meta',
      fullBox('hdlr', u32(0), Buffer.from('pict', 'latin1'), Buffer.alloc(13)),
      fullBox('pitm', u16(layout.primary)),
      box('iloc', Buffer.from([1, 0, 0, 0, 0x44, 0x00]), u16(layout.items.length), ...ilocEntries),
      fullBox('iinf', u16(layout.items.length), ...layout.items.map(infe)),
      ...(layout.references?.length
        ? [
            fullBox(
              'iref',
              ...layout.references.map((r) =>
                box(r.type, u16(r.from), u16(r.to.length), ...r.to.map(u16)),
              ),
            ),
          ]
        : []),
      box(
        'iprp',
        box('ipco', ...properties),
        box('ipma', Buffer.from([0, 0, 0, wide ? 1 : 0]), u32(ipmaEntries.length), ...ipmaEntries),
      ),
      ...(idatData.length > 0 ? [box('idat', idatData)] : []),
      ...(layout.inMeta ?? []),
    );
  };
  const ftyp = box(
    'ftyp',
    Buffer.from('avif', 'latin1'),
    u32(0),
    Buffer.from('mif1avifmiaf', 'latin1'),
  );
  const mdatAt = ftyp.length + meta(0).length;
  return Buffer.concat([ftyp, meta(mdatAt), box('mdat', mdatData), ...(layout.after ?? [])]);
}

/** The properties of a coded item of `part`: av1C, ispe and pixi, then
 *  `more`. */
export function codedProperties(part: Av1Part, ...more: Buffer[]): Buffer[] {
  return [
    avifProperty.av1C(part.av1C.subarray(4), part.av1C.subarray(0, 4)),
    avifProperty.ispe(...part.size),
    part.pixi ?? avifProperty.pixi(),
    ...more,
  ];
}

/** A one-item AVIF of `part` with `more` properties after its own. */
export function avifOfPart(part: Av1Part, ...more: Buffer[]): Buffer {
  return avifOf({
    primary: 1,
    items: [{ id: 1, type: 'av01', data: part.data, properties: codedProperties(part, ...more) }],
  });
}

/** A coded stand-in item of `size` (av1StandIn data), for layouts whose
 *  header the tests read but never decode. */
export function standInPart(size: [number, number], data: Buffer = av1StandIn(...size)): Av1Part {
  return { av1C: Buffer.from([0x81, 0x3f, 0x02, 0x00]), data, size };
}

/** A PNG of the signature, `ihdr` (default 8 x 8 RGBA) and `chunks`, then
 *  an 8 x 8 RGBA IDAT and IEND unless `chunks` hold their own. */
export function pngOfChunks(chunks: Buffer[], ihdr: Buffer = pngIhdr(8, 8)): Buffer {
  const hasIdat = chunks.some((c) => c.toString('latin1', 4, 8) === 'IDAT');
  return Buffer.concat([
    PNG_SIGNATURE,
    ihdr,
    ...chunks,
    ...(hasIdat ? [] : [pngChunk('IDAT', rgbaRows(8, 8)), PNG_IEND]),
  ]);
}

/** A zTXt chunk (keyword, compression method 0, zlib text). */
export function pngZtxt(keyword: string, text: Buffer): Buffer {
  return pngChunk(
    'zTXt',
    Buffer.concat([Buffer.from(`${keyword}\0\0`, 'latin1'), deflateSync(text)]),
  );
}

/** An iCCP chunk holding `profile`, stored by zlib. */
export function pngIccp(profile: Buffer): Buffer {
  return pngChunk('iCCP', Buffer.concat([Buffer.from('icc\0\0', 'latin1'), deflateSync(profile)]));
}

function s15Fixed16(x: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(Math.round(x * 65536));
  return b;
}

/**
 * A made-up RGB display profile (ICC version 4): the white point, three
 * colourants and three identity curves, and the `extra` tags after them.
 * Each tag's data is padded to 4 bytes.
 */
export function iccProfile(extra: Array<[string, Buffer]> = []): Buffer {
  const sig = (s: string) => Buffer.from(s, 'latin1');
  const xyz = (x: number, y: number, z: number) =>
    Buffer.concat([sig('XYZ '), u32(0), s15Fixed16(x), s15Fixed16(y), s15Fixed16(z)]);
  const curve = Buffer.concat([sig('curv'), u32(0), u32(0)]);
  const tags: Array<[string, Buffer]> = [
    ['wtpt', xyz(0.9642, 1, 0.8249)],
    ['rXYZ', xyz(0.4361, 0.2225, 0.0139)],
    ['gXYZ', xyz(0.3851, 0.7169, 0.0971)],
    ['bXYZ', xyz(0.1431, 0.0606, 0.7141)],
    ['rTRC', curve],
    ['gTRC', curve],
    ['bTRC', curve],
    ...extra,
  ];
  let at = 128 + 4 + 12 * tags.length;
  const table: Buffer[] = [u32(tags.length)];
  const bodies: Buffer[] = [];
  for (const [name, body] of tags) {
    const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4)]);
    table.push(sig(name), u32(at), u32(body.length));
    bodies.push(padded);
    at += padded.length;
  }
  const header = Buffer.alloc(128);
  header.writeUInt32BE(at, 0);
  header.writeUInt32BE(0x04200000, 8);
  header.write('mntr', 12, 'latin1');
  header.write('RGB ', 16, 'latin1');
  header.write('XYZ ', 20, 'latin1');
  header.writeUInt16BE(2026, 24);
  header.writeUInt16BE(1, 26);
  header.writeUInt16BE(1, 28);
  header.write('acsp', 36, 'latin1');
  s15Fixed16(0.9642).copy(header, 68);
  s15Fixed16(1).copy(header, 72);
  s15Fixed16(0.8249).copy(header, 76);
  return Buffer.concat([header, ...table, ...bodies]);
}

/** A multiProcessElements tag ('mpet', 3 in and 3 out) of one matrix
 *  element (identity), as a DToB0 tag holds it. */
export function iccOneElementTag(): Buffer {
  const sig = (s: string) => Buffer.from(s, 'latin1');
  const f32 = (x: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatBE(x);
    return b;
  };
  const element = Buffer.concat([
    sig('matf'),
    u32(0),
    u16(3),
    u16(3),
    ...[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0].map(f32),
  ]);
  const tableEnd = 16 + 8;
  return Buffer.concat([
    sig('mpet'),
    u32(0),
    u16(3),
    u16(3),
    u32(1),
    u32(tableEnd),
    u32(element.length),
    element,
  ]);
}

/** `jpeg` with an APP2 ICC_PROFILE segment holding `profile` right after
 *  SOI (one segment: the profile under 64 KiB). */
export function jpegWithProfile(jpeg: Buffer, profile: Buffer): Buffer {
  const body = Buffer.concat([
    Buffer.from('ICC_PROFILE\0', 'latin1'),
    Buffer.from([1, 1]),
    profile,
  ]);
  return Buffer.concat([jpeg.subarray(0, 2), jpegSegment(0xe2, body), jpeg.subarray(2)]);
}

/** A lossy WebP (`VP8 ` chunk) re-made as an extended WebP (VP8X) with an
 *  ICCP chunk holding `profile`. */
export function webpWithProfile(webp: Buffer, profile: Buffer): Buffer {
  const riffChunk = (type: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    return Buffer.concat([Buffer.from(type, 'latin1'), size, data, Buffer.alloc(data.length % 2)]);
  };
  const vp8 = webp.subarray(12);
  if (vp8.toString('latin1', 0, 4) !== 'VP8 ') throw new Error('not a lossy WebP');
  const width = vp8.readUInt16LE(8 + 6) & 0x3fff;
  const height = vp8.readUInt16LE(8 + 8) & 0x3fff;
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x20; // ICC profile present
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const body = Buffer.concat([
    Buffer.from('WEBP', 'latin1'),
    riffChunk('VP8X', vp8x),
    riffChunk('ICCP', profile),
    vp8,
  ]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
}

/** A three-component 64 x 64 progressive frame header (SOF2). */
const JPEG_SOF2_64 = jpegSegment(
  0xc2,
  Buffer.from([8, 0, 64, 0, 64, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]),
);

/** SOI, a 64 x 64 progressive frame, `scans` scans (each a header for the
 *  first component and two bytes of data) and EOI. No tables, so nothing
 *  decodes it; its markers read in order. */
export function jpegOfScans(scans: number): Buffer {
  const scan = Buffer.concat([
    jpegSegment(0xda, Buffer.from([1, 1, 0x00, 0, 0, 0])),
    Buffer.from([0x12, 0x34]),
  ]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    JPEG_SOF2_64,
    repeated(scan, scans),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** SOI, the 8 x 8 baseline frame of three components, then either one scan
 *  of all three or one scan for each, and EOI. */
export function jpegBaselineOfScans(perComponent: boolean): Buffer {
  const scan = (ids: number[]) =>
    Buffer.concat([
      jpegSegment(0xda, Buffer.from([ids.length, ...ids.flatMap((id) => [id, 0x00]), 0, 0x3f, 0])),
      Buffer.from([0x12, 0x34]),
    ]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    JPEG_SOF0_8X8,
    ...(perComponent ? [scan([1]), scan([2]), scan([3])] : [scan([1, 2, 3])]),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** SOI, the 8 x 8 baseline frame of three components, one scan naming the
 *  components `ids`, and EOI. */
export function jpegBaselineScanOf(ids: number[]): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    JPEG_SOF0_8X8,
    jpegSegment(0xda, Buffer.from([ids.length, ...ids.flatMap((id) => [id, 0x00]), 0, 0x3f, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);
}

/** A group list (grpl) of entity groups, each of `type` naming `ids`. */
export function avifGroups(...groups: Array<{ type: string; ids: number[] }>): Buffer {
  return box(
    'grpl',
    ...groups.map((g, i) => fullBox(g.type, u32(1000 + i), u32(g.ids.length), ...g.ids.map(u32))),
  );
}

/** One RIFF chunk: its name, its size (little-endian) and its data, padded
 *  to an even length. */
export function riffChunk(type: string, data: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type, 'latin1'), size, data, Buffer.alloc(data.length % 2)]);
}

/** A WebP of the extended format: VP8X for a `width` x `height` canvas with
 *  `flags`, then `chunks`, the RIFF size stating them all. */
export function webpOfChunks(
  width: number,
  height: number,
  flags: number,
  chunks: Buffer[],
): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = flags;
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), riffChunk('VP8X', vp8x), ...chunks]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
}

/** A VP8L chunk coding a `width` x `height` picture: its signature and size
 *  fields only, no image data (enough for every structure read). */
export function webpVp8lChunk(width: number, height: number): Buffer {
  const data = Buffer.alloc(5);
  data[0] = 0x2f;
  data.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 1);
  return riffChunk('VP8L', data);
}

/** A GIF of a `width` x `height` screen holding `frames` frames, each a
 *  `frame` x `frame` image descriptor at the origin with one byte of
 *  LZW data, and a trailer. Not decodable; every block reads. */
export function gifOfFrames(width: number, height: number, frames: number, frame = 1): Buffer {
  const screen = Buffer.alloc(13);
  screen.write('GIF89a', 0, 'latin1');
  screen.writeUInt16LE(width, 6);
  screen.writeUInt16LE(height, 8);
  const descriptor = Buffer.alloc(10);
  descriptor[0] = 0x2c;
  descriptor.writeUInt16LE(frame, 5);
  descriptor.writeUInt16LE(frame, 7);
  const image = Buffer.concat([descriptor, Buffer.from([2, 1, 0x44, 0])]);
  return Buffer.concat([screen, ...Array<Buffer>(frames).fill(image), Buffer.from([0x3b])]);
}

/** An animated WebP's chunks: ANIM, then `frames` ANMF chunks each holding
 *  `frame` (a frame's own chunks; default none). */
export function webpAnimationChunks(frames: number, frame: Buffer = Buffer.alloc(0)): Buffer[] {
  const anmf = riffChunk('ANMF', Buffer.concat([Buffer.alloc(16), frame]));
  return [riffChunk('ANIM', Buffer.alloc(6)), ...Array<Buffer>(frames).fill(anmf)];
}

/** A 30-byte WebP header (RIFF, WEBP, VP8X) stating a `width` x `height`
 *  canvas, each up to 2^24. */
export function webpVp8xHeader(width: number, height: number): Buffer {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(22, 4);
  b.write('WEBPVP8X', 8, 'latin1');
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(width - 1, 24, 3);
  b.writeUIntLE(height - 1, 27, 3);
  return b;
}

/** A VP8X header of 100 x 1,000,000: 100 million pixels, twice the cap. Its
 *  height needs the third byte (bytes[29]); without it the header reads as
 *  100 x 16,960. */
export const WEBP_100_BY_1000000 = webpVp8xHeader(100, 1_000_000);

/** 38-byte lossless WebP headers (VP8L) that state 7072 x 7072 and 16383 x
 *  16383 pixels: over the decoder's 50 million. */
export const WEBP_7072 = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAvn9vnBgdQrXoUtP+BiOh/AAA=',
  'base64',
);
export const WEBP_16383 = Buffer.from(
  'UklGRh4AAABXRUJQVlA4TBEAAAAv/r//DwdQrXoUtP+BiOh/AAA=',
  'base64',
);

/** A GIF of a header and logical screen of `width` x `height`, no frame. */
export function gifHeader(width: number, height: number): Buffer {
  const b = Buffer.from('GIF89a\0\0\0\0\0\0\0;', 'latin1');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return b;
}

export function svg(width: number, height: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="red"/></svg>`
  );
}

export const SVG_16000 = Buffer.from(svg(16000, 16000));

/** gzip (SVGZ) of `text` whose header carries an extra field, so bytes 4-11
 *  can be chosen: `ftypavif`. */
function svgzWithFtypAt4(text: string): Buffer {
  const gz = gzipSync(Buffer.from(text));
  const xlen = 0x6669; // 'if', read little-endian, as the extra field's length
  return Buffer.concat([
    Buffer.from([0x1f, 0x8b, 0x08, 0x04]),
    Buffer.from('ftypav', 'latin1'),
    Buffer.from('if', 'latin1'),
    Buffer.alloc(xlen),
    gz.subarray(10),
  ]);
}

/**
 * SVG text, and gzip of it, whose bytes 4-11 read `ftypavif`, which the
 * upload sniffer (lib/image-signature.ts) calls AVIF, and one under a
 * RIFF/WEBP header. The decoder must refuse each before sharp is called.
 */
export const IMAGE_LOOKALIKE_SVGS: Readonly<Record<string, Buffer>> = {
  'SVG after a comment holding ftypavif': Buffer.from(`<!--ftypavif-->${svg(8, 8)}`),
  'SVG after a processing instruction holding ftypavif': Buffer.from(`<?abftypavif?>${svg(8, 8)}`),
  'SVGZ whose gzip header holds ftypavif': svgzWithFtypAt4(svg(8, 8)),
  'SVG after whitespace and ftypavif': Buffer.from(`\n\n\n ftypavif ${svg(8, 8)}`),
};

export const SVG_UNDER_A_WEBP_HEADER = Buffer.from(`RIFF    WEBPVP8L    /   ${svg(8, 8)}`);

const heldBack: Buffer[] = [];

/** Registers inputs recordingSharp refuses without decoding. */
export function holdBackFromSharp(...inputs: Uint8Array[]): void {
  for (const input of inputs) heldBack.push(Buffer.from(input));
}

holdBackFromSharp(
  WEBP_7072,
  WEBP_16383,
  WEBP_100_BY_1000000,
  AVIF_8192_CROPPED_TO_64,
  ...Object.values(OVERSIZED_DERIVED_AVIFS),
  ...Object.values(AVIFS_BEHIND_A_FIRST_META),
  SVG_16000,
  MALFORMED_PNGS['an IHDR of 16000 x 16000 over 16 bytes of data']!,
  MALFORMED_PNGS['an IHDR of 100000 x 100000 over 16 bytes of data']!,
);

function isHeldBack(input: unknown): boolean {
  if (!(input instanceof Uint8Array)) return false;
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return heldBack.some((b) => b.length === bytes.length && b.equals(bytes));
}

/**
 * The real sharp, with every call's arguments pushed to `calls`. An input
 * registered with holdBackFromSharp throws instead of being decoded (the
 * call is still recorded).
 */
export function recordingSharp<S extends (...args: never[]) => unknown>(
  real: S,
  calls: unknown[][],
): S {
  const wrapped = (...args: Parameters<S>) => {
    calls.push(args);
    if (isHeldBack(args[0])) throw new Error('test input held back from a full-size decode');
    return real(...args);
  };
  return Object.assign(wrapped, real) as unknown as S;
}
