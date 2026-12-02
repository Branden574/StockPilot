import { deflateSync } from 'node:zlib';

import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Every sharp(...) call's arguments, the real sharp doing the work. */
const sharpCalls = vi.hoisted(() => [] as unknown[][]);
vi.mock('sharp', async (importOriginal) => {
  const { recordingSharp } = await import('@/test/image-decode-fixtures');
  const real = (await importOriginal<{ default: (...a: never[]) => unknown }>()).default;
  return { default: recordingSharp(real, sharpCalls) };
});

import {
  AV1_STAND_IN,
  av1PartWithFrameSize,
  av1StandIn,
  av1SequenceHeader,
  avifDerivedBoxes,
  avifGroups,
  avifOf,
  avifOfPart,
  avifPartsOf,
  avifProperty,
  codedProperties,
  iccOneElementTag,
  iccProfile,
  jpegBaselineOfScans,
  jpegBaselineScanOf,
  jpegFrameThen,
  jpegOfScans,
  jpegSegment,
  jpegWithProfile,
  obu,
  OBU,
  PNG_IEND,
  PNG_SIGNATURE,
  pngChunk,
  pngIccp,
  pngIhdr,
  pngOfChunks,
  pngZtxt,
  repeated,
  riffChunk,
  standInPart,
  gifOfFrames,
  webpAnimationChunks,
  webpOfChunks,
  webpVp8lChunk,
  webpWithProfile,
  type Av1Part,
  type AvifItemLayout,
} from '@/test/image-decode-fixtures';

import * as limits from './image-decode-limits';
import {
  boundedDecodeInput,
  DecodeBusy,
  DecodeRefused,
  HEAVY_MAX_WAIT_MS,
  HEAVY_MAX_WAITING,
  inHeavySlot,
  LIGHT_MAX_PIXELS,
  PNG_PASS_THROUGH_MAX_ROW_BYTES,
  SLOW_DECODE_WARN_MS,
  pngPassesUnchanged,
  readImageHeader,
  withCappedImage,
  type ImageKind,
} from './image-decode';

/**
 * S63: what the capped decoder lets sharp open is bounded by what it reads,
 * not only by the size a header states. An AVIF is read only as a still
 * picture whose every coded item has its own size and one frame of data; a
 * PNG reaches sharp without the chunks the decoder does not need; a JPEG's
 * scans are counted; an embedded colour profile is applied only when it is
 * an ordinary one. Every input here is built at run time from a few bytes
 * or from sharp's own encode of a small picture.
 */

const ALL_KINDS: readonly ImageKind[] = ['png', 'jpeg', 'webp', 'gif', 'avif'];
const CAP = 4096 * 4096;

function rgb(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } });
}

function rgba(width: number, height: number) {
  return sharp({
    create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.5 } },
  });
}

/** Whether the decoder hands `bytes` on: true when sharp may open them. */
async function opened(bytes: Buffer): Promise<boolean> {
  sharpCalls.length = 0;
  try {
    await withCappedImage(bytes, ALL_KINDS, async () => 'decoded');
  } catch (err) {
    if (err instanceof DecodeRefused) return false;
  }
  return sharpCalls.length > 0;
}

/** The first argument of every sharp call the decoder made. */
function inputsHandedToSharp(): Buffer[] {
  return sharpCalls
    .map(([first]) => first)
    .filter((first): first is Uint8Array => first instanceof Uint8Array)
    .map((first) => Buffer.from(first));
}

/** A coded item of `part` with `more` properties. */
function coded(id: number, part: Av1Part, ...more: Buffer[]): AvifItemLayout {
  return { id, type: 'av01', data: part.data, properties: codedProperties(part, ...more) };
}

/** A grid item of rows x columns making `output`, its ispe `output`. */
function gridItem(id: number, rows: number, columns: number, output: [number, number]) {
  return {
    id,
    type: 'grid',
    data: Buffer.from([
      0,
      0,
      rows - 1,
      columns - 1,
      output[0] >> 8,
      output[0] & 0xff,
      output[1] >> 8,
      output[1] & 0xff,
    ]),
    properties: [avifProperty.ispe(...output)],
    inIdat: true,
  } satisfies AvifItemLayout;
}

const STAND_IN_64 = standInPart([64, 64]);

/** A plain stand-in AVIF of one 64 x 64 item: the control the AVIF cases
 *  differ from. */
const PLAIN = avifOfPart(STAND_IN_64);

describe('AVIF: a still picture whose every coded item is bounded', () => {
  it('the plain stand-in reads (the control for the cases below)', () => {
    expect(readImageHeader(PLAIN)).toEqual({ kind: 'avif', width: 64, height: 64, heavy: true });
  });

  it('refuses a coded item without its own ispe: alone with a crop, as a grid cell, as an alpha item', () => {
    const noIspe = (id: number, ...more: Buffer[]): AvifItemLayout => ({
      id,
      type: 'av01',
      data: AV1_STAND_IN,
      properties: [avifProperty.av1C(), avifProperty.pixi(), ...more],
    });
    const cases = {
      'the primary item, cropped, beside a 64 x 64 item': avifOf({
        primary: 1,
        items: [noIspe(1, avifProperty.clap(64, 64)), coded(2, STAND_IN_64)],
      }),
      'a grid cell': avifOf({
        primary: 3,
        items: [coded(1, STAND_IN_64), noIspe(2), gridItem(3, 1, 2, [128, 64])],
        references: [{ type: 'dimg', from: 3, to: [1, 2] }],
      }),
      'an alpha item': avifOf({
        primary: 1,
        items: [coded(1, STAND_IN_64), noIspe(2, avifProperty.alpha())],
        references: [{ type: 'auxl', from: 2, to: [1] }],
      }),
    };
    for (const [label, bytes] of Object.entries(cases)) {
      expect(readImageHeader(bytes), label).toBeNull();
    }
  });

  it('refuses a top-level box other than ftyp, meta, mdat, free and skip', () => {
    const after = (type: string) =>
      Buffer.concat([
        PLAIN,
        Buffer.from([0, 0, 0, 12]),
        Buffer.from(type, 'latin1'),
        Buffer.alloc(4),
      ]);
    expect(readImageHeader(after('free'))).toMatchObject({ width: 64 });
    expect(readImageHeader(after('skip'))).toMatchObject({ width: 64 });
    for (const type of ['mini', 'moov', 'moof', 'uuid', 'meco']) {
      expect(readImageHeader(after(type)), type).toBeNull();
    }
  });

  it('refuses a box in meta it does not read, two of one, no pitm, or a handler that is not pict', () => {
    const at = (type: string) => PLAIN.indexOf(type, 0, 'latin1');
    const renamed = (from: string, to: string) => {
      const b = Buffer.from(PLAIN);
      b.write(to, at(from), 'latin1');
      return b;
    };
    expect(readImageHeader(renamed('pitm', 'grpl'))).toBeNull();
    expect(readImageHeader(renamed('pitm', 'pitx'))).toBeNull();
    expect(readImageHeader(renamed('pict', 'vide'))).toBeNull();
  });

  it('refuses an item type other than av01, grid, Exif and mime, and a primary item that is not a picture', () => {
    for (const type of ['iden', 'tmap', 'hvc1', 'jpeg', 'unci', 'iovl']) {
      const bytes = avifOf({
        primary: 1,
        items: [coded(1, STAND_IN_64), { id: 2, type, data: Buffer.alloc(8) }],
      });
      expect(readImageHeader(bytes), type).toBeNull();
    }
    const exifFirst = avifOf({
      primary: 2,
      items: [coded(1, STAND_IN_64), { id: 2, type: 'Exif', data: Buffer.alloc(8) }],
    });
    expect(readImageHeader(exifFirst)).toBeNull();
    const withExif = avifOf({
      primary: 1,
      items: [coded(1, STAND_IN_64), { id: 2, type: 'Exif', data: Buffer.alloc(8) }],
      references: [{ type: 'cdsc', from: 2, to: [1] }],
    });
    expect(readImageHeader(withExif)).toMatchObject({ width: 64 });
  });

  it(`refuses more than ${256} items`, () => {
    const exif = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: i + 2,
        type: 'Exif',
        data: Buffer.from([i & 0xff]),
      }));
    const of = (items: number) =>
      avifOf({ primary: 1, items: [coded(1, STAND_IN_64), ...exif(items - 1)] });
    expect(limits.AVIF_DECODE_MAX_ITEMS).toBe(256);
    expect(readImageHeader(of(256))).toMatchObject({ width: 64 });
    expect(readImageHeader(of(257))).toBeNull();
  });

  it('refuses a mime item stored with a content encoding; reads one stored as it is', () => {
    const withMime = (contentEncoding?: string) =>
      avifOf({
        primary: 1,
        items: [
          coded(1, STAND_IN_64),
          { id: 2, type: 'mime', data: Buffer.from('<x/>'), contentEncoding },
        ],
      });
    expect(readImageHeader(withMime())).toMatchObject({ width: 64 });
    expect(readImageHeader(withMime(''))).toMatchObject({ width: 64 });
    expect(readImageHeader(withMime('identity'))).toMatchObject({ width: 64 });
    for (const encoding of ['deflate', 'compress_zlib', 'br', 'gzip']) {
      expect(readImageHeader(withMime(encoding)), encoding).toBeNull();
    }
  });

  it('refuses an item of two extents, and extents that share bytes but for two coded items with the very same one', () => {
    const twoExtents = avifOf({
      primary: 1,
      items: [{ ...coded(1, STAND_IN_64), extents: 2 }],
    });
    const metadataShared = avifOf({
      primary: 1,
      items: [
        coded(1, STAND_IN_64),
        { id: 2, type: 'Exif', data: Buffer.alloc(64) },
        { id: 3, type: 'mime', data: Buffer.alloc(0), sameDataAs: 2 },
      ],
    });
    const exifOnPicture = avifOf({
      primary: 1,
      items: [coded(1, STAND_IN_64), { id: 2, type: 'Exif', data: Buffer.alloc(0), sameDataAs: 1 }],
    });
    // Item 2's extent starts inside item 1's and ends inside item 3's; each
    // reads as one picture's AV1 data on its own (a padding OBU first).
    const padded = { ...STAND_IN_64, data: Buffer.concat([obu(OBU.padding), AV1_STAND_IN]) };
    const partial = avifOf({
      primary: 1,
      items: [
        coded(1, padded),
        { ...coded(2, padded), sameDataAs: 1, extentShift: 3 },
        coded(3, padded),
      ],
    });
    const apart = avifOf({
      primary: 1,
      items: [coded(1, padded), coded(2, padded), coded(3, padded)],
    });
    expect(readImageHeader(apart)).toMatchObject({ width: 64 });
    expect(readImageHeader(twoExtents)).toBeNull();
    expect(readImageHeader(metadataShared)).toBeNull();
    expect(readImageHeader(exifOnPicture)).toBeNull();
    expect(readImageHeader(partial)).toBeNull();
  });

  it('reads two coded items with the very same extent, as libavif stores grid cells that encode alike', () => {
    const cell = (id: number, ...more: Buffer[]) => coded(id, STAND_IN_64, ...more);
    const bytes = avifOf({
      primary: 5,
      items: [
        cell(1),
        { ...cell(2), sameDataAs: 1 },
        cell(3, avifProperty.alpha()),
        { ...cell(4, avifProperty.alpha()), sameDataAs: 3 },
        gridItem(5, 1, 2, [128, 64]),
        {
          ...gridItem(6, 1, 2, [128, 64]),
          sameDataAs: 5,
          properties: [avifProperty.ispe(128, 64), avifProperty.alpha()],
        },
      ],
      references: [
        { type: 'dimg', from: 5, to: [1, 2] },
        { type: 'dimg', from: 6, to: [3, 4] },
        { type: 'auxl', from: 6, to: [5] },
      ],
    });
    expect(readImageHeader(bytes)).toEqual({ kind: 'avif', width: 128, height: 64, heavy: true });
  });

  it('reads an Exif or XMP item an editor emptied (an extent of length 0); refuses an empty coded item', () => {
    const emptied = avifOf({
      primary: 1,
      items: [
        coded(1, STAND_IN_64),
        { id: 2, type: 'Exif', data: Buffer.alloc(0), emptyExtent: true },
        { id: 3, type: 'mime', data: Buffer.alloc(0), emptyExtent: true },
      ],
      references: [
        { type: 'cdsc', from: 2, to: [1] },
        { type: 'cdsc', from: 3, to: [1] },
      ],
    });
    expect(readImageHeader(emptied)).toMatchObject({ kind: 'avif', width: 64 });
    const emptyPicture = avifOf({
      primary: 1,
      items: [coded(1, STAND_IN_64), { ...coded(2, STAND_IN_64), emptyExtent: true }],
    });
    expect(readImageHeader(emptyPicture)).toBeNull();
  });

  it('reads a colour grid and its alpha grid sharing one grid descriptor, as libavif writes them', () => {
    const cell = (id: number, ...more: Buffer[]) => coded(id, STAND_IN_64, ...more);
    const bytes = avifOf({
      primary: 5,
      items: [
        cell(1),
        cell(2),
        cell(3, avifProperty.alpha()),
        cell(4, avifProperty.alpha()),
        gridItem(5, 1, 2, [128, 64]),
        {
          ...gridItem(6, 1, 2, [128, 64]),
          sameDataAs: 5,
          properties: [avifProperty.ispe(128, 64), avifProperty.alpha()],
        },
      ],
      references: [
        { type: 'dimg', from: 5, to: [1, 2] },
        { type: 'dimg', from: 6, to: [3, 4] },
        { type: 'auxl', from: 6, to: [5] },
      ],
    });
    expect(readImageHeader(bytes)).toEqual({ kind: 'avif', width: 128, height: 64, heavy: true });
  });

  it('refuses an item whose AV1 data holds more than one frame, or OBUs a still picture does not hold', () => {
    const withData = (data: Buffer) => avifOfPart(standInPart([64, 64], data));
    const seq = obu(OBU.sequenceHeader);
    const frame = obu(OBU.frame);
    const accepted = {
      'a sequence header and a frame': Buffer.concat([seq, frame]),
      'a temporal delimiter first': Buffer.concat([obu(OBU.temporalDelimiter), seq, frame]),
      'a frame header and two tile groups': Buffer.concat([
        seq,
        obu(OBU.frameHeader),
        obu(OBU.tileGroup),
        obu(OBU.tileGroup),
      ]),
      'metadata and padding': Buffer.concat([seq, obu(OBU.metadata), frame, obu(OBU.padding)]),
    };
    const refused = {
      'two frames': Buffer.concat([seq, frame, frame]),
      'a frame and a frame header': Buffer.concat([seq, frame, obu(OBU.frameHeader)]),
      'no frame': seq,
      'a tile group before any frame': Buffer.concat([seq, obu(OBU.tileGroup), frame]),
      'a redundant frame header': Buffer.concat([seq, frame, obu(OBU.redundantFrameHeader)]),
      'a tile list': Buffer.concat([seq, frame, obu(8)]),
      'a reserved type': Buffer.concat([seq, frame, obu(9)]),
      'two sequence headers': Buffer.concat([seq, seq, frame]),
      'two temporal delimiters': Buffer.concat([
        obu(OBU.temporalDelimiter),
        frame,
        obu(OBU.temporalDelimiter),
      ]),
      'the forbidden bit set': Buffer.concat([
        seq,
        Buffer.from([0x80 | (OBU.frame << 3) | 2, 1, 0]),
      ]),
      'a size past the end': Buffer.concat([seq, Buffer.from([(OBU.frame << 3) | 2, 5, 0])]),
      'more metadata OBUs than the limit': Buffer.concat([
        seq,
        frame,
        ...Array.from({ length: limits.AV1_MAX_METADATA_OBUS + 1 }, () => obu(OBU.metadata)),
      ]),
      'more padding OBUs than the limit': Buffer.concat([
        seq,
        frame,
        ...Array.from({ length: limits.AV1_MAX_PADDING_OBUS + 1 }, () => obu(OBU.padding)),
      ]),
    };
    for (const [label, data] of Object.entries(accepted)) {
      expect(readImageHeader(withData(data)), label).toMatchObject({ width: 64 });
    }
    for (const [label, data] of Object.entries(refused)) {
      expect(readImageHeader(withData(data)), label).toBeNull();
    }
  });

  it('refuses an av1C whose configuration OBUs hold a frame, a temporal delimiter or a tile group, or that is over 1 KiB', () => {
    const withConfig = (config: Buffer) =>
      avifOf({
        primary: 1,
        items: [
          {
            id: 1,
            type: 'av01',
            data: AV1_STAND_IN,
            properties: [avifProperty.av1C(config), avifProperty.ispe(64, 64)],
          },
        ],
      });
    expect(readImageHeader(withConfig(obu(OBU.sequenceHeader)))).toMatchObject({ width: 64 });
    expect(readImageHeader(withConfig(obu(OBU.frame)))).toBeNull();
    expect(readImageHeader(withConfig(obu(OBU.temporalDelimiter)))).toBeNull();
    expect(
      readImageHeader(withConfig(Buffer.concat([obu(OBU.sequenceHeader), obu(OBU.frameHeader)]))),
    ).toBeNull();
    // The av1C's 4 bytes and one padding OBU filling the rest, then one byte more.
    const padding = (bytes: number) => obu(OBU.padding, Buffer.alloc(bytes - 3));
    expect(limits.AVIF_MAX_AV1C_BYTES).toBe(1024);
    expect(readImageHeader(withConfig(padding(1024 - 4)))).toMatchObject({ width: 64 });
    expect(readImageHeader(withConfig(padding(1024 - 4 + 1)))).toBeNull();
  });

  it('refuses an item that lists one property twice; reads crop, rotation and mirror once each', () => {
    const p = avifProperty;
    const once = avifOfPart(STAND_IN_64, p.clap(48, 48), p.irot(1), p.imir(0));
    expect(readImageHeader(once)).toMatchObject({ width: 64 });
    const twice: Array<[string, Buffer, Buffer]> = [
      ['a rotation', p.irot(1), p.irot(1)],
      ['a rotation of another angle', p.irot(1), p.irot(2)],
      ['a mirror', p.imir(0), p.imir(1)],
      ['a crop', p.clap(48, 48), p.clap(32, 32)],
      ['an ispe', p.ispe(32, 32), p.ispe(64, 64)],
      ['an auxC', p.alpha(), p.alpha()],
    ];
    for (const [label, a, b] of twice) {
      expect(readImageHeader(avifOfPart(STAND_IN_64, a, b)), label).toBeNull();
    }
    const colr = p.colrProfile(iccProfile());
    expect(readImageHeader(avifOfPart(STAND_IN_64, colr, colr))).toMatchObject({ width: 64 });
    expect(readImageHeader(avifOfPart(STAND_IN_64, colr, colr, colr))).toBeNull();
    // 3 of its own and 13 more is 16; one more is over the limit.
    const others = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        Buffer.concat([
          Buffer.from([0, 0, 0, 9]),
          Buffer.from(`x${String(i).padStart(3, '0')}`, 'latin1'),
          Buffer.from([i]),
        ]),
      );
    expect(limits.AVIF_MAX_PROPERTIES_PER_ITEM).toBe(16);
    expect(readImageHeader(avifOfPart(STAND_IN_64, ...others(13)))).toMatchObject({ width: 64 });
    expect(readImageHeader(avifOfPart(STAND_IN_64, ...others(14)))).toBeNull();
  });

  describe('grids', () => {
    const cells = (n: number, size: [number, number] = [64, 64]) =>
      Array.from({ length: n }, (_, i) => coded(i + 1, standInPart(size)));
    const grid = (
      rows: number,
      columns: number,
      ids: number[],
      extra: Partial<Parameters<typeof avifOf>[0]> = {},
    ) => {
      const n = rows * columns;
      return avifOf({
        primary: 100,
        items: [
          ...cells(Math.max(n, ...ids)),
          gridItem(100, rows, columns, [columns * 64, rows * 64]),
        ],
        references: [{ type: 'dimg', from: 100, to: ids }],
        ...extra,
      });
    };

    it('reads a grid of rows x columns cells named once each', () => {
      expect(readImageHeader(grid(2, 2, [1, 2, 3, 4]))).toEqual({
        kind: 'avif',
        width: 128,
        height: 128,
        heavy: true,
      });
    });

    it('refuses a grid that names a cell twice, more or fewer cells than rows x columns, or no dimg', () => {
      expect(readImageHeader(grid(2, 2, [1, 2, 3, 3]))).toBeNull();
      expect(readImageHeader(grid(2, 2, [1, 1, 1, 1]))).toBeNull();
      expect(readImageHeader(grid(2, 2, [1, 2, 3]))).toBeNull();
      expect(readImageHeader(grid(2, 2, [1, 2, 3, 4, 5]))).toBeNull();
      expect(readImageHeader(grid(2, 2, [1, 2, 3, 4], { references: [] }))).toBeNull();
      // Two dimg references from the one grid.
      expect(
        readImageHeader(
          grid(1, 2, [1, 2], {
            references: [
              { type: 'dimg', from: 100, to: [1, 2] },
              { type: 'dimg', from: 100, to: [3, 4] },
            ],
          }),
        ),
      ).toBeNull();
    });

    it('refuses a cell in two grids, a cell that is not a coded item, and cells of different sizes', () => {
      const twoGrids = avifOf({
        primary: 100,
        items: [
          ...cells(2),
          gridItem(100, 1, 2, [128, 64]),
          { ...gridItem(101, 1, 2, [128, 64]), inIdat: true },
        ],
        references: [
          { type: 'dimg', from: 100, to: [1, 2] },
          { type: 'dimg', from: 101, to: [1, 2] },
        ],
      });
      expect(readImageHeader(twoGrids)).toBeNull();
      const gridCell = avifOf({
        primary: 100,
        items: [
          coded(1, STAND_IN_64),
          coded(3, STAND_IN_64),
          gridItem(2, 1, 1, [64, 64]),
          gridItem(100, 1, 2, [128, 64]),
        ],
        references: [
          { type: 'dimg', from: 2, to: [1] },
          { type: 'dimg', from: 100, to: [3, 2] },
        ],
      });
      expect(readImageHeader(gridCell)).toBeNull();
      const mixed = avifOf({
        primary: 100,
        items: [
          coded(1, standInPart([64, 64])),
          coded(2, standInPart([32, 64])),
          gridItem(100, 1, 2, [96, 64]),
        ],
        references: [{ type: 'dimg', from: 100, to: [1, 2] }],
      });
      expect(readImageHeader(mixed)).toBeNull();
      const dimgFromCoded = avifOf({
        primary: 1,
        items: cells(2),
        references: [{ type: 'dimg', from: 1, to: [2] }],
      });
      expect(readImageHeader(dimgFromCoded)).toBeNull();
    });

    it(`refuses cells summing past ${2} times the AVIF cap`, () => {
      const of = (n: number, size: [number, number]) =>
        avifOf({
          primary: 100,
          items: [...cells(n, size), gridItem(100, 1, n, [Math.min(n * size[0], 4096), size[1]])],
          references: [{ type: 'dimg', from: 100, to: Array.from({ length: n }, (_, i) => i + 1) }],
        });
      expect(limits.AVIF_GRID_MAX_CELL_PIXELS).toBe(2 * CAP);
      expect(readImageHeader(of(2, [4096, 4096]))).toMatchObject({ width: 4096, height: 4096 });
      expect(readImageHeader(of(3, [4096, 4096]))).toBeNull();
    });

    it('refuses a grid whose data does not read to its end', () => {
      const bytes = avifOf({
        primary: 100,
        items: [
          ...cells(2),
          { ...gridItem(100, 1, 2, [128, 64]), data: Buffer.from([0, 0, 0, 1, 0, 128, 0, 64, 0]) },
        ],
        references: [{ type: 'dimg', from: 100, to: [1, 2] }],
      });
      expect(readImageHeader(bytes)).toBeNull();
    });
  });

  describe('auxiliary items and the pixels of every coded item', () => {
    const alpha = (id: number, size: [number, number] = [64, 64]) =>
      coded(id, standInPart(size), avifProperty.alpha());

    it('reads a picture with an alpha item, a grid whose cells each have an alpha item, and a thumbnail with its own alpha item', () => {
      const withAlpha = avifOf({
        primary: 1,
        items: [coded(1, STAND_IN_64), alpha(2)],
        references: [{ type: 'auxl', from: 2, to: [1] }],
      });
      expect(readImageHeader(withAlpha)).toMatchObject({ width: 64 });
      const cellAlpha = avifOf({
        primary: 100,
        items: [
          coded(1, STAND_IN_64),
          coded(2, STAND_IN_64),
          alpha(3),
          alpha(4),
          gridItem(100, 1, 2, [128, 64]),
        ],
        references: [
          { type: 'dimg', from: 100, to: [1, 2] },
          { type: 'auxl', from: 3, to: [1] },
          { type: 'auxl', from: 4, to: [2] },
        ],
      });
      expect(readImageHeader(cellAlpha)).toMatchObject({ width: 128, height: 64 });
      const thumbnail = avifOf({
        primary: 1,
        items: [
          coded(1, STAND_IN_64),
          alpha(2),
          coded(3, standInPart([32, 32])),
          alpha(4, [32, 32]),
        ],
        references: [
          { type: 'auxl', from: 2, to: [1] },
          { type: 'thmb', from: 3, to: [1] },
          { type: 'auxl', from: 4, to: [3] },
          { type: 'prem', from: 1, to: [2] },
        ],
      });
      expect(readImageHeader(thumbnail)).toMatchObject({ width: 64 });
    });

    it('refuses an auxiliary item with one of its own, an auxl naming two items, and an item with two auxiliary items', () => {
      const of = (
        references: Array<{ type: string; from: number; to: number[] }>,
        items = [coded(1, STAND_IN_64), alpha(2), alpha(3)],
      ) => readImageHeader(avifOf({ primary: 1, items, references }));
      expect(
        of([
          { type: 'auxl', from: 2, to: [1] },
          { type: 'auxl', from: 3, to: [2] },
        ]),
      ).toBeNull();
      expect(of([{ type: 'auxl', from: 2, to: [1, 3] }])).toBeNull();
      expect(
        of([
          { type: 'auxl', from: 2, to: [1] },
          { type: 'auxl', from: 3, to: [1] },
        ]),
      ).toBeNull();
      expect(
        of([
          { type: 'auxl', from: 2, to: [1] },
          { type: 'auxl', from: 2, to: [3] },
        ]),
      ).toBeNull();
      expect(of([{ type: 'auxl', from: 2, to: [2] }])).toBeNull();
      // From an item with no auxC, or to an item that is not a picture.
      expect(
        of([{ type: 'auxl', from: 3, to: [1] }], [coded(1, STAND_IN_64), coded(3, STAND_IN_64)]),
      ).toBeNull();
      expect(
        of(
          [{ type: 'auxl', from: 2, to: [4] }],
          [coded(1, STAND_IN_64), alpha(2), { id: 4, type: 'Exif', data: Buffer.alloc(4) }],
        ),
      ).toBeNull();
      // thmb, cdsc and prem name one item each.
      for (const type of ['thmb', 'cdsc', 'prem']) {
        expect(of([{ type, from: 2, to: [1, 3] }]), type).toBeNull();
      }
      // A reference type a still picture does not hold, or to an item that is not there.
      expect(of([{ type: 'base', from: 2, to: [1] }])).toBeNull();
      expect(of([{ type: 'auxl', from: 2, to: [9] }])).toBeNull();
    });

    it('refuses a reference naming one item more than once, or more items than the file has, and reads it within a few milliseconds', () => {
      const of = (references: Array<{ type: string; from: number; to: number[] }>) =>
        avifOf({ primary: 1, items: [coded(1, STAND_IN_64), alpha(2)], references });
      expect(readImageHeader(of([{ type: 'auxl', from: 2, to: [1] }]))).toMatchObject({
        width: 64,
      });
      for (const n of [2, 3, 65_535]) {
        const bytes = of([{ type: 'auxl', from: 2, to: Array<number>(n).fill(1) }]);
        const started = performance.now();
        expect(readImageHeader(bytes), String(n)).toBeNull();
        expect(performance.now() - started, String(n)).toBeLessThan(50);
      }
      // A reference to the item itself.
      expect(readImageHeader(of([{ type: 'cdsc', from: 1, to: [1] }]))).toBeNull();
      // More ids in all than AVIF_MAX_REFERENCE_IDS, however they are spread.
      expect(limits.AVIF_MAX_REFERENCE_IDS).toBe(512);
      const many = of(
        Array.from({ length: 255 }, () => ({ type: 'cdsc', from: 2, to: [1] })).concat([
          { type: 'auxl', from: 2, to: [1] },
        ]),
      );
      const started = performance.now();
      readImageHeader(many);
      expect(performance.now() - started).toBeLessThan(50);
    });

    it('refuses an auxiliary item that is a grid cell', () => {
      const bytes = avifOf({
        primary: 100,
        items: [coded(1, STAND_IN_64), alpha(2), gridItem(100, 1, 2, [128, 64])],
        references: [
          { type: 'dimg', from: 100, to: [1, 2] },
          { type: 'auxl', from: 2, to: [1] },
        ],
      });
      expect(readImageHeader(bytes)).toBeNull();
    });

    it(`refuses coded items summing past ${3} times the AVIF cap`, () => {
      const of = (n: number) =>
        avifOf({
          primary: 1,
          items: Array.from({ length: n }, (_, i) => coded(i + 1, standInPart([4096, 4096]))),
        });
      expect(limits.AVIF_MAX_TOTAL_CODED_PIXELS).toBe(3 * CAP);
      expect(readImageHeader(of(3))).toMatchObject({ width: 4096, height: 4096 });
      expect(readImageHeader(of(4))).toBeNull();
    });
  });

  it('reads its limits without walking the bytes again for each item, and without walking past a limit', () => {
    // 256 items sharing the largest av1C allowed (1 KiB of padding OBUs).
    const config = obu(OBU.padding, Buffer.alloc(1024 - 4 - 3));
    const shared = avifOf({
      primary: 1,
      items: Array.from({ length: 256 }, (_, i) => ({
        id: i + 1,
        type: 'av01',
        data: AV1_STAND_IN,
        properties: [avifProperty.av1C(config), avifProperty.ispe(64, 64)],
      })),
    });
    // One item of 8 MiB of the smallest OBUs there are.
    const smallest = Buffer.alloc(8 * 1024 * 1024, 0);
    for (let i = 0; i < smallest.length; i += 2) smallest[i] = (OBU.padding << 3) | 2;
    const long = avifOfPart(standInPart([64, 64], Buffer.concat([AV1_STAND_IN, smallest])));
    // A PNG of the most chunks allowed, one of them dropped.
    const empty = pngChunk('IDAT', Buffer.alloc(0));
    const many = Buffer.concat([
      PNG_SIGNATURE,
      pngIhdr(8, 8),
      pngChunk('tEXt', Buffer.from('a\0b', 'latin1')),
      pngChunk('IDAT', deflateSync(Buffer.alloc(8 * 33))),
      Buffer.concat(Array<Buffer>(limits.PNG_MAX_CHUNKS - 4).fill(empty)),
      PNG_IEND,
    ]);
    const timed = (run: () => unknown) => {
      const started = performance.now();
      const result = run();
      return { result, ms: performance.now() - started };
    };
    const a = timed(() => readImageHeader(shared));
    const b = timed(() => readImageHeader(long));
    expect(a.result).toMatchObject({ width: 64 });
    expect(b.result).toBeNull();
    const c = timed(() => boundedDecodeInput(many, ['png']).input.length);
    expect(c.result).toBeLessThan(many.length);
    // Generous, for a loaded machine: each takes a few ms.
    for (const { ms } of [a, b, c]) expect(ms).toBeLessThan(1000);
  });
});

describe('AVIF: the AV1 data allows no frame larger than the item’s ispe', () => {
  const seqObu = (width: number, height: number, opts?: Parameters<typeof av1SequenceHeader>[2]) =>
    obu(OBU.sequenceHeader, av1SequenceHeader(width, height, opts));
  /** One 64 x 64 item whose data is `data`, its av1C holding `config`. */
  const item64 = (data: Buffer, config: Buffer = Buffer.alloc(0)) =>
    avifOf({
      primary: 1,
      items: [
        {
          id: 1,
          type: 'av01',
          data,
          properties: [avifProperty.av1C(config), avifProperty.ispe(64, 64), avifProperty.pixi()],
        },
      ],
    });
  const frame = obu(OBU.frame);

  it('refuses a picture coded larger than its ispe, in either side', async () => {
    const big = avifPartsOf(await rgb(256, 256).avif({ effort: 0 }).toBuffer()).primary;
    expect(readImageHeader(avifOfPart(big))).toMatchObject({ width: 256, height: 256 });
    expect(readImageHeader(avifOfPart({ ...big, size: [64, 64] }))).toBeNull();
    expect(readImageHeader(avifOfPart({ ...big, size: [256, 64] }))).toBeNull();
    expect(readImageHeader(avifOfPart({ ...big, size: [64, 256] }))).toBeNull();
  });

  it('reads the sequence header in the data and in the av1C, and refuses either one over the ispe', () => {
    expect(readImageHeader(item64(Buffer.concat([seqObu(64, 64), frame])))).toMatchObject({
      width: 64,
    });
    expect(readImageHeader(item64(frame, seqObu(64, 64)))).toMatchObject({ width: 64 });
    expect(readImageHeader(item64(Buffer.concat([seqObu(4096, 4096), frame])))).toBeNull();
    expect(readImageHeader(item64(frame, seqObu(4096, 4096)))).toBeNull();
    expect(
      readImageHeader(item64(Buffer.concat([seqObu(64, 64), frame]), seqObu(65, 64))),
    ).toBeNull();
  });

  it('reads a full sequence header field by field: timing, a decoder model, operating points, display delays', () => {
    const full = {
      timingLeadingZeros: 3,
      decoderModelDelayBits: 10,
      operatingPoints: 3,
      displayDelay: true,
    };
    for (const opts of [{ full: true }, { timingLeadingZeros: 0 }, full]) {
      const label = JSON.stringify(opts);
      expect(
        readImageHeader(item64(Buffer.concat([seqObu(64, 64, opts), frame]))),
        label,
      ).toMatchObject({
        width: 64,
      });
      expect(
        readImageHeader(item64(Buffer.concat([seqObu(64, 65, opts), frame]))),
        label,
      ).toBeNull();
      expect(readImageHeader(item64(frame, seqObu(8192, 8192, opts))), label).toBeNull();
    }
  });

  it(`refuses a variable-length number of more than ${20} leading zero bits in the timing information`, () => {
    expect(limits.AV1_MAX_UVLC_LEADING_ZEROS).toBe(20);
    const withZeros = (zeros: number) =>
      readImageHeader(
        item64(Buffer.concat([seqObu(64, 64, { timingLeadingZeros: zeros }), frame])),
      );
    expect(withZeros(20)).toMatchObject({ width: 64 });
    for (const zeros of [21, 25, 31, 32]) expect(withZeros(zeros), `${zeros}`).toBeNull();
  });

  it('refuses a sequence header cut short, and a reduced header that is not a still picture', () => {
    const header = av1SequenceHeader(64, 64);
    expect(
      readImageHeader(
        item64(Buffer.concat([obu(OBU.sequenceHeader, header.subarray(0, 3)), frame])),
      ),
    ).toBeNull();
    const notStill = Buffer.from(header);
    notStill[0] = notStill[0]! & ~0x10;
    expect(
      readImageHeader(item64(Buffer.concat([obu(OBU.sequenceHeader, notStill), frame]))),
    ).toBeNull();
  });

  it('a frame stating a size over its sequence header’s maximum is not decoded', async () => {
    // The reader bounds the sequence header's maximum; a frame larger than
    // it is not decoded.
    const part = avifPartsOf(await rgb(64, 64).avif({ effort: 0 }).toBuffer()).primary;
    const matching = {
      ...av1PartWithFrameSize(part, [64, 64], [64, 64]),
      size: [64, 64] as [number, number],
    };
    const over = {
      ...av1PartWithFrameSize(part, [32, 32], [64, 64]),
      size: [32, 32] as [number, number],
    };
    expect(readImageHeader(avifOfPart(matching))).toMatchObject({ width: 64, height: 64 });
    expect(readImageHeader(avifOfPart(over))).toMatchObject({ width: 32, height: 32 });
    const png = await withCappedImage(avifOfPart(matching), ['avif'], (img) =>
      img.png().toBuffer(),
    );
    expect((await sharp(png).metadata()).width).toBe(64);
    await expect(
      withCappedImage(avifOfPart(over), ['avif'], (img) => img.png().toBuffer()),
    ).rejects.toThrow();
  });
});

describe('AVIF: a picture with a gain map, and references that lead back', () => {
  const toneMapLayout = (
    overrides: {
      references?: Array<{ type: string; from: number; to: number[] }>;
      groups?: Buffer[];
      primary?: number;
      extra?: AvifItemLayout[];
    } = {},
  ) =>
    avifOf({
      primary: overrides.primary ?? 1,
      items: [
        coded(1, STAND_IN_64),
        { id: 2, type: 'tmap', data: Buffer.alloc(40, 1) },
        coded(3, standInPart([32, 32])),
        ...(overrides.extra ?? []),
      ],
      references: overrides.references ?? [{ type: 'dimg', from: 2, to: [1, 3] }],
      inMeta: overrides.groups ?? [avifGroups({ type: 'altr', ids: [2, 1] })],
    });

  it('reads a picture with a tone map and its gain map, as libavif writes one', () => {
    expect(readImageHeader(toneMapLayout())).toEqual({
      kind: 'avif',
      width: 64,
      height: 64,
      heavy: true,
    });
    // Without the group list too.
    expect(readImageHeader(toneMapLayout({ groups: [] }))).toMatchObject({ width: 64 });
  });

  it('refuses a tone map that is the primary item, names other items, or is named; and other groups', () => {
    const cases = {
      'the tone map primary': toneMapLayout({ primary: 2 }),
      'the gain map first': toneMapLayout({ references: [{ type: 'dimg', from: 2, to: [3, 1] }] }),
      'three items': toneMapLayout({ references: [{ type: 'dimg', from: 2, to: [1, 3, 3] }] }),
      'the primary twice': toneMapLayout({ references: [{ type: 'dimg', from: 2, to: [1, 1] }] }),
      'no dimg': toneMapLayout({ references: [] }),
      'two dimg': toneMapLayout({
        references: [
          { type: 'dimg', from: 2, to: [1, 3] },
          { type: 'dimg', from: 2, to: [1, 3] },
        ],
      }),
      'a thumbnail reference from it': toneMapLayout({
        references: [
          { type: 'dimg', from: 2, to: [1, 3] },
          { type: 'thmb', from: 2, to: [1] },
        ],
      }),
      'named by another item': toneMapLayout({
        references: [
          { type: 'dimg', from: 2, to: [1, 3] },
          { type: 'cdsc', from: 3, to: [2] },
        ],
      }),
      'two tone maps': toneMapLayout({
        extra: [{ id: 4, type: 'tmap', data: Buffer.alloc(40, 2) }],
        references: [
          { type: 'dimg', from: 2, to: [1, 3] },
          { type: 'dimg', from: 4, to: [1, 3] },
        ],
      }),
      'two groups': toneMapLayout({
        groups: [avifGroups({ type: 'altr', ids: [2, 1] }, { type: 'altr', ids: [2, 1] })],
      }),
      'another kind of group': toneMapLayout({
        groups: [avifGroups({ type: 'ster', ids: [1, 3] })],
      }),
      'a group naming no item': toneMapLayout({
        groups: [avifGroups({ type: 'altr', ids: [2, 9] })],
      }),
      'a gain map over its ispe': avifOf({
        primary: 1,
        items: [
          coded(1, STAND_IN_64),
          { id: 2, type: 'tmap', data: Buffer.alloc(40, 1) },
          { ...coded(3, standInPart([32, 32])), data: av1StandIn(64, 64) },
        ],
        references: [{ type: 'dimg', from: 2, to: [1, 3] }],
      }),
    };
    for (const [label, bytes] of Object.entries(cases)) {
      expect(readImageHeader(bytes), label).toBeNull();
    }
  });

  it('refuses a picture whose alpha item is a grid holding that picture, and two grids each holding the other’s alpha picture', () => {
    const selfAlpha = avifOf({
      primary: 1,
      items: [
        coded(1, STAND_IN_64),
        {
          ...gridItem(2, 1, 1, [64, 64]),
          properties: [avifProperty.ispe(64, 64), avifProperty.alpha()],
        },
      ],
      references: [
        { type: 'dimg', from: 2, to: [1] },
        { type: 'auxl', from: 2, to: [1] },
      ],
    });
    const crossed = avifOf({
      primary: 10,
      items: [
        coded(1, STAND_IN_64),
        coded(2, STAND_IN_64),
        {
          ...gridItem(10, 1, 1, [64, 64]),
          properties: [avifProperty.ispe(64, 64), avifProperty.alpha()],
        },
        {
          ...gridItem(11, 1, 1, [64, 64]),
          properties: [avifProperty.ispe(64, 64), avifProperty.alpha()],
        },
      ],
      references: [
        { type: 'dimg', from: 10, to: [1] },
        { type: 'dimg', from: 11, to: [2] },
        { type: 'auxl', from: 11, to: [1] },
        { type: 'auxl', from: 10, to: [2] },
      ],
    });
    // The control: the same items without the ring, an alpha grid of its own cell.
    const control = avifOf({
      primary: 10,
      items: [
        coded(1, STAND_IN_64),
        coded(2, STAND_IN_64, avifProperty.alpha()),
        gridItem(10, 1, 1, [64, 64]),
        {
          ...gridItem(11, 1, 1, [64, 64]),
          properties: [avifProperty.ispe(64, 64), avifProperty.alpha()],
        },
      ],
      references: [
        { type: 'dimg', from: 10, to: [1] },
        { type: 'dimg', from: 11, to: [2] },
        { type: 'auxl', from: 11, to: [10] },
      ],
    });
    expect(readImageHeader(control)).toMatchObject({ width: 64 });
    expect(readImageHeader(selfAlpha)).toBeNull();
    expect(readImageHeader(crossed)).toBeNull();
  });
});

describe('AVIF from encoders, decoded', () => {
  /** Decodes `bytes` through the decoder and reports the size made. */
  async function decoded(bytes: Buffer) {
    const png = await withCappedImage(bytes, ['avif'], (img) => img.png().toBuffer());
    const meta = await sharp(png).metadata();
    return { width: meta.width, height: meta.height, alpha: meta.hasAlpha };
  }

  it.each([
    ['plain', () => rgb(120, 90).avif({ effort: 0 })],
    ['with alpha', () => rgba(120, 90).avif({ effort: 0 })],
    ['10-bit', () => rgb(120, 90).avif({ effort: 0, bitdepth: 10 })],
    ['12-bit', () => rgb(120, 90).avif({ effort: 0, bitdepth: 12 })],
    ['4:4:4', () => rgb(120, 90).avif({ effort: 0, chromaSubsampling: '4:4:4' })],
    ['lossless', () => rgb(120, 90).avif({ effort: 0, lossless: true })],
    [
      'with a P3 profile and EXIF',
      () =>
        rgb(120, 90)
          .withIccProfile('p3')
          .withExif({ IFD0: { Make: 'Made up' } })
          .avif({ effort: 0 }),
    ],
  ] as const)('sharp’s %s AVIF', async (_label, make) => {
    const bytes = await make().toBuffer();
    expect(readImageHeader(bytes)).toMatchObject({ kind: 'avif', width: 120, height: 90 });
    expect(await decoded(bytes)).toMatchObject({ width: 120, height: 90 });
  });

  it('a grid of real cells, each its own data, with an alpha grid', async () => {
    const parts = avifPartsOf(await rgba(64, 64).avif({ effort: 0 }).toBuffer());
    const colour = (id: number) => coded(id, parts.primary);
    const alphaCell = (id: number) => coded(id, parts.alpha!, avifProperty.alpha());
    const bytes = avifOf({
      primary: 5,
      items: [
        colour(1),
        colour(2),
        alphaCell(3),
        alphaCell(4),
        gridItem(5, 1, 2, [128, 64]),
        {
          ...gridItem(6, 1, 2, [128, 64]),
          sameDataAs: 5,
          properties: [avifProperty.ispe(128, 64), avifProperty.alpha()],
        },
      ],
      references: [
        { type: 'dimg', from: 5, to: [1, 2] },
        { type: 'dimg', from: 6, to: [3, 4] },
        { type: 'auxl', from: 6, to: [5] },
      ],
    });
    expect(await decoded(bytes)).toEqual({ width: 128, height: 64, alpha: true });
  });

  it('a grid whose cells each have their own alpha item, and a picture with a thumbnail that has its own', async () => {
    const parts = avifPartsOf(await rgba(64, 64).avif({ effort: 0 }).toBuffer());
    const small = avifPartsOf(await rgba(32, 32).avif({ effort: 0 }).toBuffer());
    const cellAlpha = avifOf({
      primary: 100,
      items: [
        coded(1, parts.primary),
        coded(2, parts.primary),
        coded(3, parts.alpha!, avifProperty.alpha()),
        coded(4, parts.alpha!, avifProperty.alpha()),
        gridItem(100, 1, 2, [128, 64]),
      ],
      references: [
        { type: 'dimg', from: 100, to: [1, 2] },
        { type: 'auxl', from: 3, to: [1] },
        { type: 'auxl', from: 4, to: [2] },
      ],
    });
    expect(await decoded(cellAlpha)).toMatchObject({ width: 128, height: 64 });
    const thumbnail = avifOf({
      primary: 1,
      items: [
        coded(1, parts.primary),
        coded(2, parts.alpha!, avifProperty.alpha()),
        coded(3, small.primary),
        coded(4, small.alpha!, avifProperty.alpha()),
      ],
      references: [
        { type: 'auxl', from: 2, to: [1] },
        { type: 'thmb', from: 3, to: [1] },
        { type: 'auxl', from: 4, to: [3] },
      ],
    });
    expect(await decoded(thumbnail)).toEqual({ width: 64, height: 64, alpha: true });
  });

  it('a grid built the way earlier tests built one, each tile its own data', async () => {
    const tileData = avifPartsOf(await rgb(64, 64).avif({ effort: 0 }).toBuffer()).primary;
    const bytes = avifDerivedBoxes({
      type: 'grid',
      rows: 2,
      columns: 2,
      tile: [64, 64],
      output: [128, 128],
      ispe: [128, 128],
      tileData: { av1C: tileData.av1C, data: tileData.data },
    });
    expect(await decoded(bytes)).toMatchObject({ width: 128, height: 128 });
  });
});

describe('PNG: sharp opens the PNG without the chunks the decoder does not need', () => {
  const rows = (n = 8) => deflateSync(Buffer.alloc(n * (1 + n * 4)));

  it('hands sharp a PNG without its text chunks, IHDR, IDAT and IEND byte for byte', async () => {
    const ihdr = pngIhdr(8, 8);
    const idat = pngChunk('IDAT', rows());
    const bytes = Buffer.concat([
      PNG_SIGNATURE,
      ihdr,
      pngChunk('tEXt', Buffer.from('Comment\0made up', 'latin1')),
      pngZtxt('Comment', Buffer.alloc(4096, 'a')),
      pngChunk('iTXt', Buffer.from('Comment\0\0\0\0\0made up', 'latin1')),
      idat,
      pngChunk('tEXt', Buffer.from('After\0the pixels', 'latin1')),
      PNG_IEND,
      Buffer.from('bytes after the end'),
    ]);
    sharpCalls.length = 0;
    await withCappedImage(bytes, ['png'], (img) => img.raw().toBuffer());
    const handed = inputsHandedToSharp();
    expect(handed.length).toBeGreaterThan(0);
    for (const input of handed) {
      expect(input.equals(Buffer.concat([PNG_SIGNATURE, ihdr, idat, PNG_IEND]))).toBe(true);
    }
  });

  it('keeps the chunks that change the pixels, the first of each before the first IDAT', async () => {
    const kept = [
      pngChunk('gAMA', Buffer.from([0, 0, 0xb1, 0x8f])),
      pngChunk('pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])),
      pngChunk('sRGB', Buffer.from([0])),
    ];
    const idat = pngChunk('IDAT', rows());
    const bytes = Buffer.concat([
      PNG_SIGNATURE,
      pngIhdr(8, 8),
      ...kept,
      pngChunk('gAMA', Buffer.from([0, 0, 0, 1])),
      pngChunk('caBX', Buffer.alloc(32)),
      idat,
      pngChunk('pHYs', Buffer.alloc(9)),
      PNG_IEND,
    ]);
    const { input } = boundedDecodeInput(bytes, ['png']);
    expect(
      input.equals(Buffer.concat([PNG_SIGNATURE, pngIhdr(8, 8), ...kept, idat, PNG_IEND])),
    ).toBe(true);
    // Nothing dropped: the bytes as they are.
    const plain = pngOfChunks(kept);
    expect(boundedDecodeInput(plain, ['png']).input.equals(plain)).toBe(true);
  });

  it('refuses an unknown critical chunk, a chunk name that is not four letters, no IDAT, and a chunk cut short', () => {
    const whole = Buffer.concat([PNG_SIGNATURE, pngIhdr(8, 8), pngChunk('IDAT', rows())]);
    const refused = {
      'an unknown critical chunk': pngOfChunks([pngChunk('ABCD', Buffer.alloc(4))]),
      'a chunk name with a digit': pngOfChunks([pngChunk('tEX1', Buffer.alloc(4))]),
      'no IDAT': Buffer.concat([PNG_SIGNATURE, pngIhdr(8, 8), PNG_IEND]),
      'cut inside its last IDAT': whole.subarray(0, whole.length - 5),
      'a few bytes after its last IDAT': Buffer.concat([whole, Buffer.from([0, 0, 0])]),
      'a second IHDR': pngOfChunks([pngIhdr(8, 8)]),
    };
    for (const [label, bytes] of Object.entries(refused)) {
      expect(() => boundedDecodeInput(bytes, ['png']), label).toThrow(DecodeRefused);
    }
  });

  it('hands on a PNG that ends after its last IDAT with an IEND added, and decodes it', async () => {
    const png = await rgba(8, 8).png().toBuffer();
    const cut = png.subarray(0, png.length - 12);
    expect(cut.subarray(-12).toString('latin1', 4, 8)).not.toBe('IEND');
    expect(boundedDecodeInput(cut, ['png']).input.equals(png)).toBe(true);
    const out = await withCappedImage(cut, ['png'], (img) => img.raw().toBuffer());
    expect(out.equals(await sharp(png).raw().toBuffer())).toBe(true);
  });

  it('drops an iCCP that does not inflate or inflates past 4 MiB, and an ancillary chunk over its limit; keeps a 2 MiB profile', () => {
    const profileOf = (bytes: number) =>
      Buffer.concat([iccProfile(), Buffer.alloc(bytes - iccProfile().length)]);
    const kept = pngOfChunks([pngIccp(profileOf(2 * 1024 * 1024))]);
    expect(boundedDecodeInput(kept, ['png']).input.equals(kept)).toBe(true);
    for (const [label, chunk] of Object.entries({
      'an iCCP inflating past 4 MiB': pngIccp(profileOf(4 * 1024 * 1024 + 1)),
      'an iCCP that is not zlib data': pngChunk('iCCP', Buffer.from('icc\0\0not zlib', 'latin1')),
      'an iCCP with no profile name': pngChunk(
        'iCCP',
        Buffer.concat([Buffer.from([0, 0]), deflateSync(iccProfile())]),
      ),
      'a gAMA over 1 KiB': pngChunk('gAMA', Buffer.alloc(1025)),
    })) {
      expect(boundedDecodeInput(pngOfChunks([chunk]), ['png']).input, label).toEqual(
        pngOfChunks([]),
      );
    }
    // EXIF holds the orientation, so it is kept up to its limit, never
    // dropped: over it, the file is refused.
    const exif = (n: number) => pngOfChunks([pngChunk('eXIf', Buffer.alloc(n))]);
    expect(
      boundedDecodeInput(exif(1024 * 1024 + 1), ['png']).input.equals(exif(1024 * 1024 + 1)),
    ).toBe(true);
    expect(() => boundedDecodeInput(exif(4 * 1024 * 1024 + 1), ['png'])).toThrow(DecodeRefused);
  });

  it('decodes a PNG whose colour profile does not inflate, its colours unconverted', async () => {
    const png = await rgb(8, 8).png().toBuffer();
    const damaged = Buffer.concat([
      png.subarray(0, 33),
      pngChunk('iCCP', Buffer.from('icc\0\0not zlib', 'latin1')),
      png.subarray(33),
    ]);
    const out = await withCappedImage(damaged, ['png'], (img) => img.raw().toBuffer());
    expect(out.equals(await sharp(png).raw().toBuffer())).toBe(true);
  });

  it('drops text chunks whatever their size, so the decode costs what the pixels cost', () => {
    const text = pngZtxt('Comment', Buffer.alloc(8 * 1024 * 1024));
    const bytes = pngOfChunks([text, text, text]);
    const { input } = boundedDecodeInput(bytes, ['png']);
    expect(input.length).toBe(pngOfChunks([]).length);
  });

  it(`refuses more than ${65_536} chunks`, () => {
    const of = (chunks: number) =>
      Buffer.concat([
        PNG_SIGNATURE,
        pngIhdr(8, 8),
        pngChunk('IDAT', rows()),
        Buffer.concat(Array<Buffer>(chunks - 3).fill(pngChunk('IDAT', Buffer.alloc(0)))),
        PNG_IEND,
      ]);
    expect(() => boundedDecodeInput(of(65_536), ['png'])).not.toThrow();
    expect(() => boundedDecodeInput(of(65_537), ['png'])).toThrow(DecodeRefused);
  });

  it('decodes the same pixels with and without the chunks dropped', async () => {
    const withText = (png: Buffer) =>
      Buffer.concat([
        png.subarray(0, 33),
        pngChunk('tEXt', Buffer.from('Comment\0made up', 'latin1')),
        pngZtxt('Other', Buffer.alloc(1000, 'b')),
        png.subarray(33),
      ]);
    const sources = {
      'RGBA 8-bit': await rgba(40, 30).png().toBuffer(),
      'RGB 16-bit': await rgb(40, 30).png().toColourspace('rgb16').toBuffer(),
      'palette with transparency': await rgba(40, 30).png({ palette: true }).toBuffer(),
      interlaced: await rgba(40, 30).png({ progressive: true }).toBuffer(),
      'a P3 profile and EXIF': await rgb(40, 30)
        .withIccProfile('p3')
        .withExif({ IFD0: { Make: 'Made up' } })
        .png()
        .toBuffer(),
    };
    for (const [label, source] of Object.entries(sources)) {
      const bytes = withText(source);
      const before = await sharp(bytes).raw().toBuffer();
      const after = await withCappedImage(bytes, ['png'], (img) => img.raw().toBuffer());
      expect(after.equals(before), label).toBe(true);
    }
  });
});

describe('JPEG: the scans are counted', () => {
  it(`refuses a JPEG of more than ${100} scan markers before sharp; hands on one of ${100}`, async () => {
    expect(await opened(jpegOfScans(101))).toBe(false);
    expect(await opened(jpegOfScans(2000))).toBe(false);
    expect(await opened(jpegOfScans(100))).toBe(true);
  });

  it('reads a baseline JPEG sent as one scan per component, or one scan of fewer than all, as heavy; one scan of all three as light', () => {
    const header = (heavy: boolean) => ({ kind: 'jpeg', width: 8, height: 8, heavy });
    const read = (bytes: Buffer) => boundedDecodeInput(bytes, ['jpeg']).header;
    expect(read(jpegBaselineOfScans(false))).toEqual(header(false));
    expect(read(jpegBaselineScanOf([1, 2, 3]))).toEqual(header(false));
    expect(read(jpegBaselineOfScans(true))).toEqual(header(true));
    expect(read(jpegBaselineScanOf([1]))).toEqual(header(true));
    expect(read(jpegBaselineScanOf([1, 2]))).toEqual(header(true));
  });

  it('hands the decoder the picture up to its own end: a photo carrying other bytes after it decodes', async () => {
    const photo = await rgb(64, 48).jpeg().toBuffer();
    // Made-up bytes after the picture's EOI holding 150 scan markers.
    const trailer = Buffer.alloc(150 * 400, 0x5a);
    for (let i = 0; i < 150; i += 1) trailer.writeUInt16BE(0xffda, i * 400 + 7);
    const withTrailer = Buffer.concat([photo, trailer]);
    expect(boundedDecodeInput(withTrailer, ['jpeg']).input.equals(photo)).toBe(true);
    expect(await opened(withTrailer)).toBe(true);
    expect(inputsHandedToSharp().every((input) => input.equals(photo))).toBe(true);
    const png = await withCappedImage(withTrailer, ['jpeg'], (img) => img.png().toBuffer());
    expect((await sharp(png).metadata()).width).toBe(64);
    // The same scans inside the picture are refused.
    expect(await opened(jpegOfScans(150))).toBe(false);
  });

  it('counts every scan marker in the bytes it hands on, wherever it lies in them', async () => {
    const scan = Buffer.concat([
      jpegSegment(0xda, Buffer.from([1, 1, 0x00, 0, 0, 0])),
      Buffer.from([0x12, 0x34]),
    ]);
    // SOI and the frame of jpegOfScans, then the parts below.
    const frame = jpegOfScans(0).subarray(0, -2);
    const end = Buffer.from([0xff, 0xd9]);
    const between = (filler: Buffer, n: number) =>
      Buffer.concat([frame, ...Array<Buffer>(n).fill(Buffer.concat([filler, scan])), end]);
    for (const filler of [
      Buffer.alloc(0),
      Buffer.from([0xff, 0xff]),
      Buffer.from([0x00, 0x77]),
      Buffer.from([0xff, 0x05, 0x00, 0x00]),
    ]) {
      const label = filler.toString('hex');
      expect(await opened(between(filler, 100)), label).toBe(true);
      expect(await opened(between(filler, 101)), label).toBe(false);
    }
    // Inside a segment's contents as well.
    const inComment = (n: number) =>
      Buffer.concat([frame, jpegSegment(0xfe, repeated(Buffer.from([0xff, 0xda]), n)), end]);
    expect(await opened(inComment(100))).toBe(true);
    expect(await opened(inComment(101))).toBe(false);
    // An end marker inside a segment is not the picture's end.
    const endInComment = Buffer.concat([frame, jpegSegment(0xfe, end), repeated(scan, 101), end]);
    expect(await opened(endInComment)).toBe(false);
  });

  it(`refuses a JPEG handing on more than ${4096} APP1, APP2 and APP13 markers; hands on ${4096}`, async () => {
    expect(limits.JPEG_MAX_APP_MARKERS).toBe(4096);
    // EXIF and profile segments are handed on, so they are counted.
    const kept = (i: number) =>
      i % 2 === 0
        ? jpegSegment(0xe1, Buffer.from('Exif\0\0', 'latin1'))
        : jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0', 'latin1'));
    const mixed = (n: number) => Array.from({ length: n }, (_, i) => kept(i));
    expect(await opened(jpegFrameThen(...mixed(4096)))).toBe(true);
    expect(await opened(jpegFrameThen(...mixed(4097)))).toBe(false);
    // Past the most segments the walk reads, nothing is dropped and all are counted.
    const empty = (marker: number) => jpegSegment(marker, Buffer.alloc(0));
    expect(await opened(jpegFrameThen(repeated(empty(0xe1), 400_000)))).toBe(false);
    // Other APP segments and comments are not handed on, so not counted.
    const others = Array.from({ length: 20_000 }, (_, i) =>
      empty([0xe1, 0xe2, 0xed, 0xfe][i % 4]!),
    );
    expect(await opened(jpegFrameThen(...others))).toBe(true);
    // After the picture's end they are not handed on, so not counted.
    const picture = jpegFrameThen();
    const after = Buffer.concat([picture, repeated(kept(1), 4097)]);
    expect(boundedDecodeInput(after, ['jpeg']).input.equals(picture)).toBe(true);
  });

  it('hands the decoder a JPEG without the APP and comment segments it does not read, keeping JFIF, EXIF, the profile and Adobe', async () => {
    const base = await rgb(64, 48)
      .withIccProfile('p3')
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    // Several MB of made-up data in segments a decoder skips, before the frame.
    const filler = (seed: number) => {
      const data = Buffer.alloc(65_000);
      let x = seed;
      for (let i = 0; i < data.length; i += 1) {
        x = (Math.imul(x, 1_103_515_245) + 12_345) >>> 0;
        data[i] = x >>> 24;
      }
      return data;
    };
    const unread = Array.from({ length: 64 }, (_, i) =>
      jpegSegment([0xe3, 0xe1, 0xed, 0xfe][i % 4]!, filler(i + 1)),
    );
    const adobe = jpegSegment(0xee, Buffer.from('Adobe\0\x64\0\0\0\0\0', 'latin1'));
    const bytes = Buffer.concat([base.subarray(0, 2), adobe, ...unread, base.subarray(2)]);
    expect(bytes.length).toBeGreaterThan(4_000_000);
    const { header, input } = boundedDecodeInput(bytes, ['jpeg']);
    expect(header).toMatchObject({ kind: 'jpeg', width: 64, height: 48 });
    expect(
      Buffer.from(input).equals(Buffer.concat([base.subarray(0, 2), adobe, base.subarray(2)])),
    ).toBe(true);
    // The orientation and the profile still apply.
    const out = await withCappedImage(bytes, ['jpeg'], (img) => img.png().toBuffer());
    expect(await sharp(out).metadata()).toMatchObject({ width: 48, height: 64 });
    const meta = await withCappedImage(bytes, ['jpeg'], (img) => img.metadata());
    expect(meta.icc).toBeDefined();
    expect(meta.orientation).toBe(6);
    // A file with nothing to drop is handed on as it is.
    expect(boundedDecodeInput(base, ['jpeg']).input.equals(base)).toBe(true);
  });

  it('JPEGs from sharp read as before: baseline light, progressive and mozjpeg heavy, none refused', async () => {
    const cases = {
      baseline: [await rgb(300, 200).jpeg().toBuffer(), false],
      'baseline with EXIF and a profile': [
        await rgb(300, 200)
          .withIccProfile('p3')
          .withExif({ IFD0: { Make: 'Made up' } })
          .jpeg()
          .toBuffer(),
        false,
      ],
      progressive: [await rgb(300, 200).jpeg({ progressive: true }).toBuffer(), true],
      mozjpeg: [await rgb(300, 200).jpeg({ mozjpeg: true }).toBuffer(), true],
      'optimised scans': [await rgb(300, 200).jpeg({ optimiseScans: true }).toBuffer(), true],
    } as const;
    for (const [label, [bytes, heavy]] of Object.entries(cases)) {
      expect(boundedDecodeInput(bytes, ['jpeg']).header, label).toEqual({
        kind: 'jpeg',
        width: 300,
        height: 200,
        heavy,
      });
      expect(await opened(bytes), label).toBe(true);
    }
  });
});

describe('embedded colour profiles', () => {
  /** The ignoreIcc option of each sharp call made with `input`. */
  function ignoreIccFor(input: Buffer): unknown[] {
    return sharpCalls
      .filter(([first]) => first instanceof Uint8Array && Buffer.from(first).equals(input))
      .map(([, options]) => (options as { ignoreIcc?: unknown }).ignoreIcc);
  }

  const elementProfile = iccProfile([['D2B0', iccOneElementTag()]]);

  it('opens sharp ignoring a profile that holds a DToB0 tag, in a PNG, JPEG, WebP or AVIF', async () => {
    const small = avifPartsOf(await rgb(16, 16).avif({ effort: 0 }).toBuffer()).primary;
    const carriers = {
      png: Buffer.concat([
        PNG_SIGNATURE,
        pngIhdr(8, 8, { colourType: 2 }),
        pngIccp(elementProfile),
        pngChunk('IDAT', deflateSync(Buffer.alloc(8 * 25))),
        PNG_IEND,
      ]),
      jpeg: jpegWithProfile(await rgb(16, 16).jpeg().toBuffer(), elementProfile),
      webp: webpWithProfile(await rgb(16, 16).webp().toBuffer(), elementProfile),
      avif: avifOfPart(small, avifProperty.colrProfile(elementProfile)),
    };
    for (const [kind, bytes] of Object.entries(carriers)) {
      expect((await sharp(bytes).metadata()).icc?.length, `${kind} carries the profile`).toBe(
        elementProfile.length,
      );
      sharpCalls.length = 0;
      await withCappedImage(bytes, ALL_KINDS, (img) => img.png().toBuffer());
      const options = ignoreIccFor(bytes);
      expect(options.length, kind).toBeGreaterThan(0);
      expect(options.at(-1), kind).toBe(true);
    }
  });

  it('applies an ordinary sRGB or Display P3 profile', async () => {
    for (const profile of ['srgb', 'p3'] as const) {
      for (const bytes of [
        await rgb(16, 16).withIccProfile(profile).png().toBuffer(),
        await rgb(16, 16).withIccProfile(profile).jpeg().toBuffer(),
        await rgb(16, 16).withIccProfile(profile).webp().toBuffer(),
        await rgb(16, 16).withIccProfile(profile).avif({ effort: 0 }).toBuffer(),
      ]) {
        sharpCalls.length = 0;
        await withCappedImage(bytes, ALL_KINDS, (img) => img.png().toBuffer());
        const options = ignoreIccFor(bytes);
        expect(options.length, profile).toBeGreaterThan(0);
        expect(
          options.every((o) => o === false),
          profile,
        ).toBe(true);
      }
    }
  });

  it('iccProfileIsPlain: the made-up display profile, and what it refuses', () => {
    const plain = limits.iccProfileIsPlain;
    expect(plain!(iccProfile())).toBe(true);
    for (const tag of ['D2B0', 'D2B3', 'B2D0', 'B2D3']) {
      expect(plain!(iccProfile([[tag, Buffer.from('XYZ \0\0\0\0', 'latin1')]])), tag).toBe(false);
    }
    expect(plain!(iccProfile([['A2B0', iccOneElementTag()]])), 'mpet data under another tag').toBe(
      false,
    );
    const truncated = iccProfile().subarray(0, 131);
    expect(plain!(truncated)).toBe(false);
    const tooManyTags = Buffer.from(iccProfile());
    tooManyTags.writeUInt32BE(101, 128);
    expect(plain!(tooManyTags)).toBe(false);
    const outside = Buffer.from(iccProfile());
    outside.writeUInt32BE(outside.length, 132 + 4);
    expect(plain!(outside)).toBe(false);
  });
});

describe('PNG passed unchanged: rows pdfkit unfilters in JavaScript are bounded', () => {
  const LOGO = { maxEdgePx: 1024, maxBytes: 1024 * 1024 };

  /** A PNG of `size` square, every row Paeth-filtered (filter 4). */
  function paethPng(size: number, colourType: 2 | 3 | 6, bitDepth: 8 | 16, extra: Buffer[] = []) {
    const channels = { 2: 3, 3: 1, 6: 4 }[colourType];
    const rowBytes = (size * channels * bitDepth) / 8;
    const row = Buffer.alloc(1 + rowBytes);
    row[0] = 4;
    return Buffer.concat([
      PNG_SIGNATURE,
      pngIhdr(size, size, { colourType, bitDepth }),
      ...extra,
      pngChunk('IDAT', deflateSync(Buffer.concat(Array<Buffer>(size).fill(row)), { level: 9 })),
      PNG_IEND,
    ]);
  }

  it(`passes a 400 x 400 RGBA 16-bit PNG (${1_280_400} row bytes) and an opaque 1024 x 1024 RGB one`, async () => {
    expect(PNG_PASS_THROUGH_MAX_ROW_BYTES).toBe(1_280_400);
    expect(await pngPassesUnchanged(paethPng(400, 6, 16), LOGO)).toBe(true);
    expect(await pngPassesUnchanged(paethPng(1024, 2, 8), LOGO)).toBe(true);
  });

  it('refuses a 1024 x 1024 RGBA PNG, 8 or 16 bits, at the logo limits, and a palette PNG with transparency past the budget', async () => {
    expect(await pngPassesUnchanged(paethPng(1024, 6, 8), LOGO)).toBe(false);
    expect(await pngPassesUnchanged(paethPng(1024, 6, 16), LOGO)).toBe(false);
    const palette = [
      pngChunk('PLTE', Buffer.alloc(3, 0x80)),
      pngChunk('tRNS', Buffer.from([0x40])),
    ];
    expect(await pngPassesUnchanged(paethPng(1024, 3, 8, palette), LOGO)).toBe(true);
    // 1024 x 1024 palette rows are 1,049,600 bytes: under. An RGB PNG with tRNS of 1024 is over.
    const rgbTrns = [pngChunk('tRNS', Buffer.from([0, 1, 0, 2, 0, 3]))];
    expect(await pngPassesUnchanged(paethPng(1024, 2, 8, rgbTrns), LOGO)).toBe(false);
    expect(await pngPassesUnchanged(paethPng(1024, 2, 8), LOGO)).toBe(true);
  });
});

describe('WebP: one still picture, cut at its own end', () => {
  const ANIMATED = 0x02;
  const still = (width: number, height: number, ...chunks: Buffer[]) =>
    webpOfChunks(width, height, 0, [...chunks, webpVp8lChunk(width, height)]);

  it('does not open an animated WebP from sharp', async () => {
    const frame = (r: number) =>
      sharp({
        create: { width: 16, height: 12, channels: 4, background: { r, g: 0, b: 0, alpha: 1 } },
      })
        .png()
        .toBuffer();
    const bytes = await sharp([await frame(10), await frame(200)], { join: { animated: true } })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    expect(await opened(bytes)).toBe(false);
  });

  it('refuses the animation flag, and an ANIM or ANMF chunk with the flag off', () => {
    expect(() => boundedDecodeInput(still(8, 8), ['webp'])).not.toThrow();
    const flagged = webpOfChunks(8, 8, ANIMATED, [webpVp8lChunk(8, 8)]);
    expect(() => boundedDecodeInput(flagged, ['webp'])).toThrow(DecodeRefused);
    for (const chunks of [
      webpAnimationChunks(0),
      webpAnimationChunks(2),
      webpAnimationChunks(2).slice(1),
    ]) {
      const bytes = webpOfChunks(8, 8, 0, [...chunks, webpVp8lChunk(8, 8)]);
      expect(() => boundedDecodeInput(bytes, ['webp'])).toThrow(DecodeRefused);
      // Wherever the chunks stand.
      const before = webpOfChunks(8, 8, 0, [webpVp8lChunk(8, 8), ...chunks]);
      expect(() => boundedDecodeInput(before, ['webp'])).toThrow(DecodeRefused);
    }
  });

  it('refuses chunks that do not fill the file exactly, two pictures, a second VP8X, and more than 64 chunks', () => {
    const whole = still(8, 8, riffChunk('EXIF', Buffer.alloc(40)));
    expect(() => boundedDecodeInput(whole, ['webp'])).not.toThrow();
    const refused = {
      'cut short': whole.subarray(0, whole.length - 10),
      'two pictures': still(8, 8, webpVp8lChunk(8, 8)),
      'two EXIF chunks': still(
        8,
        8,
        riffChunk('EXIF', Buffer.alloc(4)),
        riffChunk('EXIF', Buffer.alloc(4)),
      ),
      'a second VP8X': still(8, 8, riffChunk('VP8X', Buffer.alloc(10))),
      'no picture': webpOfChunks(8, 8, 0, []),
      'a picture of another size than the canvas': webpOfChunks(8, 8, 0, [webpVp8lChunk(16, 8)]),
      'a chunk whose size runs past the end': Buffer.concat([
        whole.subarray(0, 12),
        riffChunk('VP8X', Buffer.alloc(10)).subarray(0, 4),
        Buffer.from([0xff, 0xff, 0xff, 0x00]),
        whole.subarray(20),
      ]),
      'more than 64 chunks': still(
        8,
        8,
        ...Array.from({ length: 63 }, () => riffChunk('ABCD', Buffer.alloc(2))),
      ),
    };
    for (const [label, bytes] of Object.entries(refused)) {
      expect(() => boundedDecodeInput(bytes, ['webp']), label).toThrow(DecodeRefused);
    }
    expect(limits.WEBP_MAX_CHUNKS).toBe(64);
    // 64 chunks in all (VP8X, 62 others, the picture) still read.
    const at64 = still(
      8,
      8,
      ...Array.from({ length: 62 }, () => riffChunk('ABCD', Buffer.alloc(2))),
    );
    expect(() => boundedDecodeInput(at64, ['webp'])).not.toThrow();
  });

  it('reads a WebP holding chunks it does not use, and hands the decoder a rebuilt file without them', async () => {
    const real = await rgb(24, 16).webp({ lossless: true }).toBuffer();
    // The picture chunk of a real file, wrapped in the extended format with
    // made-up chunks before and after it.
    const vp8l = real.subarray(12);
    const extra = riffChunk('ABCD', Buffer.alloc(33, 0x5a));
    const bytes = webpOfChunks(24, 16, 0, [extra, vp8l, riffChunk('ZZZZ', Buffer.alloc(6))]);
    const { header, input } = boundedDecodeInput(bytes, ['webp']);
    expect(header).toMatchObject({ kind: 'webp', width: 24, height: 16 });
    const handed = Buffer.from(input);
    expect(handed.includes(Buffer.from('ABCD'))).toBe(false);
    expect(handed.includes(Buffer.from('ZZZZ'))).toBe(false);
    expect(handed.equals(webpOfChunks(24, 16, 0, [vp8l]))).toBe(true);
    expect(await opened(bytes)).toBe(true);
    // The simple format: only the picture chunk is handed on.
    const simpleWithMore = Buffer.concat([real, riffChunk('ABCD', Buffer.alloc(9))]);
    simpleWithMore.writeUInt32LE(simpleWithMore.length - 8, 4);
    expect(Buffer.from(boundedDecodeInput(simpleWithMore, ['webp']).input).equals(real)).toBe(true);
    expect(await opened(simpleWithMore)).toBe(true);
  });

  it('hands the decoder the RIFF file only: bytes after the end its header states are not handed on', () => {
    const whole = still(8, 8);
    const longer = Buffer.concat([whole, Buffer.alloc(7, 0xff)]);
    expect(boundedDecodeInput(longer, ['webp']).input.equals(whole)).toBe(true);
  });

  it('still WebPs from sharp read as before: light, none refused, the same bytes handed on', async () => {
    for (const bytes of [
      await rgb(120, 90).webp().toBuffer(),
      await rgba(120, 90).webp().toBuffer(),
      await rgba(120, 90).webp({ lossless: true }).toBuffer(),
      await rgb(120, 90)
        .withIccProfile('p3')
        .withExif({ IFD0: { Make: 'Made up' } })
        .webp()
        .toBuffer(),
    ]) {
      const { header, input } = boundedDecodeInput(bytes, ['webp']);
      expect(header).toEqual({ kind: 'webp', width: 120, height: 90, heavy: false });
      expect(input.equals(bytes)).toBe(true);
      expect(await opened(bytes)).toBe(true);
    }
  });
});

describe('GIF: its frames counted and measured, cut at its trailer', () => {
  it('reads a GIF from sharp, and hands on only the bytes up to its trailer', async () => {
    const gif = await rgb(40, 30).gif().toBuffer();
    const longer = Buffer.concat([gif, Buffer.alloc(50, 0x21)]);
    const { header, input } = boundedDecodeInput(longer, ['gif']);
    expect(header).toEqual({ kind: 'gif', width: 40, height: 30, heavy: true });
    expect(input.equals(gif)).toBe(true);
    const png = await withCappedImage(longer, ['gif'], (img) => img.png().toBuffer());
    expect(await sharp(png).metadata()).toMatchObject({ width: 40, height: 30 });
  });

  it(`refuses more than ${4096} frames`, () => {
    expect(limits.GIF_MAX_FRAMES).toBe(4096);
    expect(() => boundedDecodeInput(gifOfFrames(8, 8, 4096), ['gif'])).not.toThrow();
    expect(() => boundedDecodeInput(gifOfFrames(8, 8, 4097), ['gif'])).toThrow(DecodeRefused);
  });

  it('measures the picture by its largest frame as well as its screen', () => {
    expect(boundedDecodeInput(gifOfFrames(8, 8, 1, 4000), ['gif']).header).toMatchObject({
      width: 4000,
      height: 4000,
    });
    expect(() => boundedDecodeInput(gifOfFrames(8, 1, 1, 5000), ['gif'])).toThrow(
      /gif 5000x5000 is over/,
    );
  });

  it('refuses a block it does not know, a block cut short, and no frame', () => {
    const one = gifOfFrames(8, 8, 1);
    for (const [label, bytes] of Object.entries({
      'an unknown block': Buffer.concat([
        one.subarray(0, 13),
        Buffer.from([0x99]),
        one.subarray(13),
      ]),
      'cut short': one.subarray(0, one.length - 3),
      'no frame': gifOfFrames(8, 8, 0),
    })) {
      expect(() => boundedDecodeInput(bytes, ['gif']), label).toThrow(DecodeRefused);
    }
  });
});

describe('a slow decode is logged', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs the kind, size, bytes and time of a decode over 5 s, and nothing else', async () => {
    expect(SLOW_DECODE_WARN_MS).toBe(5000);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bytes = await rgb(12, 10).webp().toBuffer();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    await withCappedImage(bytes, ['webp'], async () => {
      now += 4000;
      return 'quick';
    });
    expect(warn).not.toHaveBeenCalled();
    await withCappedImage(bytes, ['webp'], async () => {
      now += 6000;
      return 'slow';
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toBe(
      `[image-decode] slow decode: webp 12x10, ${bytes.length} bytes, 6000 ms`,
    );
  });

  it('logs a decode still running after 5 s while it runs, before it ends', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const bytes = await rgb(12, 10).webp().toBuffer();
      let finish: (value: string) => void = () => undefined;
      let started: () => void = () => undefined;
      const inWork = new Promise<void>((resolve) => (started = resolve));
      const running = withCappedImage(bytes, ['webp'], () => {
        started();
        return new Promise<string>((resolve) => (finish = resolve));
      });
      await inWork;
      vi.advanceTimersByTime(4999);
      expect(warn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toBe(
        `[image-decode] slow decode still running: webp 12x10, ${bytes.length} bytes, over 5000 ms`,
      );
      finish('done');
      await expect(running).resolves.toBe('done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the timer when a decode ends: nothing is logged later', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const bytes = await rgb(12, 10).webp().toBuffer();
      await withCappedImage(bytes, ['webp'], async () => 'quick');
      vi.advanceTimersByTime(60_000);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('photos as phones and cameras make them are still read', () => {
  it('a 48 megapixel baseline JPEG turned on its side, and a 12 megapixel progressive one with a P3 profile', async () => {
    const big = await rgb(8000, 6000)
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 70 })
      .toBuffer();
    expect((await sharp(big).metadata()).orientation).toBe(6);
    expect(boundedDecodeInput(big, ['jpeg']).header).toEqual({
      kind: 'jpeg',
      width: 8000,
      height: 6000,
      heavy: false,
    });
    const small = await withCappedImage(big, ['jpeg'], (img) =>
      img.resize({ width: 400, height: 400, fit: 'inside' }).png().toBuffer(),
    );
    expect(await sharp(small).metadata()).toMatchObject({ width: 300, height: 400 });

    const progressive = await rgb(4032, 3024)
      .withIccProfile('p3')
      .jpeg({ mozjpeg: true, quality: 70 })
      .toBuffer();
    expect(boundedDecodeInput(progressive, ['jpeg']).header.heavy).toBe(true);
    expect(await opened(progressive)).toBe(true);
  }, 60_000);

  it('the largest picture read is 50 million pixels: a 50 megapixel sensor fits, one over it does not', () => {
    const header = (width: number, height: number) =>
      Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        jpegSegment(
          0xc0,
          Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
        ),
        jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
        Buffer.from([0x12, 0x34, 0xff, 0xd9]),
      ]);
    expect(() => boundedDecodeInput(header(8160, 6120), ['jpeg'])).not.toThrow();
    expect(() => boundedDecodeInput(header(8165, 6124), ['jpeg'])).toThrow(
      /is over 50000000 pixels/,
    );
  });

  it('a motion photo (a picture, then a few megabytes of video) and a PNG with text, a profile and EXIF', async () => {
    const photo = await rgb(1200, 900).jpeg().toBuffer();
    const video = Buffer.alloc(4 * 1024 * 1024);
    for (let i = 0; i < video.length; i += 1) video[i] = (i * 2654435761) >>> 24;
    const motion = Buffer.concat([photo, video]);
    expect(await opened(motion)).toBe(true);
    const png = await rgb(300, 200)
      .withIccProfile('p3')
      .withExif({ IFD0: { Make: 'Made up' } })
      .png()
      .toBuffer();
    const withText = Buffer.concat([
      png.subarray(0, 33),
      pngZtxt('Comment', Buffer.alloc(200_000, 0x41)),
      png.subarray(33),
    ]);
    expect(await opened(withText)).toBe(true);
    expect(inputsHandedToSharp().every((b) => !b.includes(Buffer.from('zTXt')))).toBe(true);
  });

  it('an AVIF from sharp, with and without alpha, at 2048 x 1536', async () => {
    for (const bytes of [
      await rgb(2048, 1536).avif({ effort: 0 }).toBuffer(),
      await rgba(2048, 1536).avif({ effort: 0 }).toBuffer(),
    ]) {
      expect(await opened(bytes)).toBe(true);
    }
  }, 60_000);
});

describe('PNG: the compressed rows are bounded by the rows the header states', () => {
  /** An `size` x `size` 8-bit RGB PNG whose IDAT chunks hold `idat` bytes
   *  in all (made-up bytes; not decodable), split into `parts` chunks. */
  function pngWithIdat(size: number, idat: number, parts = 1, interlace = 0): Buffer {
    const data = Buffer.alloc(idat, 0x41);
    const step = Math.ceil(idat / parts);
    const chunks: Buffer[] = [];
    for (let at = 0; at < idat; at += step)
      chunks.push(pngChunk('IDAT', data.subarray(at, at + step)));
    return Buffer.concat([
      PNG_SIGNATURE,
      pngIhdr(size, size, { colourType: 2, interlace }),
      ...chunks,
      PNG_IEND,
    ]);
  }

  it('reads the raw row size from the header, for every pass of an interlaced picture', () => {
    // 8 rows of a filter byte and 8 x 3 bytes.
    expect(limits.pngRawBytes(pngWithIdat(8, 1))).toBe(200);
    // Adam7 on 8 x 8: passes of 1x1, 1x1, 2x1, 2x2, 4x2, 4x4 and 8x4 pixels.
    expect(limits.pngRawBytes(pngWithIdat(8, 1, 1, 1))).toBe(4 + 4 + 7 + 14 + 26 + 52 + 100);
    expect(limits.pngMaxIdatBytes(200)).toBe(200 + 25 + 1024);
  });

  it('refuses IDAT data past the bound, counted over every IDAT chunk; reads it at the bound', () => {
    const max = limits.pngMaxIdatBytes(200);
    expect(() => boundedDecodeInput(pngWithIdat(8, max), ['png'])).not.toThrow();
    expect(() => boundedDecodeInput(pngWithIdat(8, max, 7), ['png'])).not.toThrow();
    expect(() => boundedDecodeInput(pngWithIdat(8, max + 1), ['png'])).toThrow(DecodeRefused);
    expect(() => boundedDecodeInput(pngWithIdat(8, max + 1, 7), ['png'])).toThrow(DecodeRefused);
    const interlacedMax = limits.pngMaxIdatBytes(207);
    expect(() => boundedDecodeInput(pngWithIdat(8, interlacedMax, 1, 1), ['png'])).not.toThrow();
    expect(() => boundedDecodeInput(pngWithIdat(8, interlacedMax + 1, 1, 1), ['png'])).toThrow(
      DecodeRefused,
    );
  });

  it('PNGs from sharp, with rows that do not compress, read and decode: 16-bit, interlaced, palette, stored', async () => {
    const noise = (width: number, height: number, channels: 3 | 4) => {
      const data = Buffer.alloc(width * height * channels);
      let x = 7;
      for (let i = 0; i < data.length; i += 1) {
        x = (Math.imul(x, 1_103_515_245) + 12_345) >>> 0;
        data[i] = x >>> 24;
      }
      return sharp(data, { raw: { width, height, channels } });
    };
    for (const bytes of [
      await noise(64, 48, 4).toColourspace('rgb16').png().toBuffer(),
      await noise(64, 48, 4).png({ progressive: true }).toBuffer(),
      await noise(64, 48, 3).png({ palette: true }).toBuffer(),
      await noise(64, 48, 4).png({ compressionLevel: 0 }).toBuffer(),
      await noise(64, 48, 4)
        .toColourspace('rgb16')
        .png({ progressive: true, compressionLevel: 0 })
        .toBuffer(),
    ]) {
      expect(() => boundedDecodeInput(bytes, ['png'])).not.toThrow();
      const out = await withCappedImage(bytes, ['png'], (img) =>
        img.raw().toBuffer({ resolveWithObject: true }),
      );
      expect([out.info.width, out.info.height]).toEqual([64, 48]);
    }
  });
});

describe('which decodes run one at a time', () => {
  it(`a WebP over ${2048 * 2048} pixels is heavy; one at that size is light`, async () => {
    expect(LIGHT_MAX_PIXELS).toBe(2048 * 2048);
    const at = await rgb(2048, 2048).webp({ quality: 10 }).toBuffer();
    const over = await rgb(2049, 2048).webp({ quality: 10 }).toBuffer();
    expect(boundedDecodeInput(at, ['webp']).header.heavy).toBe(false);
    expect(boundedDecodeInput(over, ['webp']).header.heavy).toBe(true);
  });

  /** Whether `bytes` decoded with `limits` waits for a heavy decode already
   *  running. The light control in the same test shows the wait is long
   *  enough for a decode that does not queue to finish. */
  async function waitsForTheSlot(bytes: Buffer, limits: { fullSize?: boolean }): Promise<boolean> {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = inHeavySlot(() => held);
    let done = false;
    const decode = withCappedImage(
      bytes,
      ['jpeg', 'png'],
      async (img) => {
        await img.metadata();
        done = true;
      },
      limits,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    const finishedWhileHeld = done;
    release();
    await blocker;
    await decode;
    return !finishedWhileHeld;
  }

  it('a picture turned by its EXIF orientation and decoded at full size over the limit waits; the same at or under it, mirrored only, or resized afterwards does not', async () => {
    const turned = (width: number, height: number, orientation: number) =>
      rgb(width, height).withMetadata({ orientation }).jpeg({ quality: 30 }).toBuffer();
    const over = await turned(2100, 2048, 6);
    expect(boundedDecodeInput(over, ['jpeg']).header.heavy).toBe(false);
    expect(await waitsForTheSlot(over, { fullSize: true })).toBe(true);
    expect(await waitsForTheSlot(await turned(2100, 2048, 3), { fullSize: true })).toBe(true);
    expect(await waitsForTheSlot(await turned(2100, 2048, 8), { fullSize: true })).toBe(true);
    expect(await waitsForTheSlot(over, {})).toBe(false);
    expect(await waitsForTheSlot(await turned(2048, 2048, 6), { fullSize: true })).toBe(false);
    expect(await waitsForTheSlot(await turned(2100, 2048, 2), { fullSize: true })).toBe(false);
    expect(await waitsForTheSlot(await turned(2100, 2048, 1), { fullSize: true })).toBe(false);
    // Any kind: a PNG with the same orientation.
    const png = await rgb(2100, 2048)
      .withMetadata({ orientation: 6 })
      .png({ compressionLevel: 1 })
      .toBuffer();
    expect((await sharp(png).metadata()).orientation).toBe(6);
    expect(await waitsForTheSlot(png, { fullSize: true })).toBe(true);
  }, 60_000);
});

describe('the heavy slot: a bounded queue', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it(`refuses at once past ${56} waiting, and runs every waiter in order once the slot frees`, async () => {
    expect(HEAVY_MAX_WAITING).toBe(56);
    const first = deferred();
    const order: number[] = [];
    const running = inHeavySlot(() => first.promise);
    const waiting = Array.from({ length: HEAVY_MAX_WAITING }, (_, i) =>
      inHeavySlot(async () => {
        order.push(i);
      }),
    );
    await expect(inHeavySlot(async () => 'never')).rejects.toBeInstanceOf(DecodeBusy);
    first.resolve();
    await running;
    await Promise.all(waiting);
    expect(order).toEqual(Array.from({ length: HEAVY_MAX_WAITING }, (_, i) => i));
    // The slot is free again.
    await expect(inHeavySlot(async () => 'ran')).resolves.toBe('ran');
  });

  it(`refuses a decode that waited ${30_000} ms, and the slot carries on`, async () => {
    expect(HEAVY_MAX_WAIT_MS).toBe(30_000);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = deferred();
    const running = inHeavySlot(() => first.promise);
    let ran = false;
    const waiter = inHeavySlot(async () => {
      ran = true;
    });
    const refused = expect(waiter).rejects.toBeInstanceOf(DecodeBusy);
    vi.advanceTimersByTime(HEAVY_MAX_WAIT_MS - 1);
    const later = inHeavySlot(async () => 'later');
    vi.advanceTimersByTime(1);
    await refused;
    first.resolve();
    await running;
    await expect(later).resolves.toBe('later');
    expect(ran).toBe(false);
  });

  it('drops a waiting decode when its request ends, and refuses one whose request already ended', async () => {
    const first = deferred();
    const running = inHeavySlot(() => first.promise);
    const controller = new AbortController();
    let ran = false;
    const waiter = inHeavySlot(async () => {
      ran = true;
    }, controller.signal);
    const next = inHeavySlot(async () => 'next');
    controller.abort();
    await expect(waiter).rejects.toBeInstanceOf(DecodeBusy);
    await expect(inHeavySlot(async () => 'x', controller.signal)).rejects.toBeInstanceOf(
      DecodeBusy,
    );
    first.resolve();
    await running;
    await expect(next).resolves.toBe('next');
    expect(ran).toBe(false);
  });

  it('a busy refusal is a DecodeRefused, so every path answers it as a refusal', () => {
    expect(new DecodeBusy('x')).toBeInstanceOf(DecodeRefused);
  });
});
