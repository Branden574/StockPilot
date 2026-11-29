import { deflateRawSync, deflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  PDF_UNREADABLE_STREAM_MODE,
  SCAN_TIME_BUDGET_MS,
  scanDocumentBytes,
  type ScanNote,
} from './document-threat-scan';
import { IMAGE_MAX_PIXELS } from './image-structure';
import { inspectUpload, inspectUploadWithNotes } from './upload-inspect';

// ---------------------------------------------------------------------------
// Part 6, stage 6d: the scanner reads a picture by its own structure and a
// PDF stream by its own dictionary. Every fixture is a tiny made-up file
// built here (the repository is public): no real malware, no working exploit,
// nothing downloaded. A "script" is a PDF name token with nothing behind it.
//
// THE MAIN RISK IS A FALSE REFUSAL, so most of this file is ordinary files
// that must pass: a phone's motion photo and Ultra HDR JPEG, a Samsung-style
// trailer, an iPhone-shaped HEIC, PDFs shaped like an office suite's, a
// browser's print, Word's export and a scanner's, and a seeded noise corpus.
// ---------------------------------------------------------------------------

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const bytesOf = (s: string): Uint8Array => Uint8Array.from(ascii(s));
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

/** A small seeded generator, so the noise is the same on every run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function noise(random: () => number, length: number): Uint8Array {
  return Uint8Array.from({ length }, () => Math.floor(random() * 256));
}

function scanWithNotes(bytes: Uint8Array, kind: Parameters<typeof scanDocumentBytes>[1]) {
  const notes: ScanNote[] = [];
  const threat = scanDocumentBytes(bytes, kind, { notes });
  return { threat, notes };
}

// ═══════════════════ pictures ═══════════════════

const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  ...be16(body.length + 2),
  ...body,
];
const sof = (width: number, height: number) =>
  segment(0xc0, [8, ...be16(height), ...be16(width), 1, 1, 0x11, 0]);
const sos = segment(0xda, [1, 1, 0, 0, 0x3f, 0]);
const scanData = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd1, 0x56];
const exifThumbnail = segment(0xe1, [
  ...ascii('Exif'),
  0,
  0,
  0xff,
  0xd8,
  ...sof(4, 3),
  ...sos,
  0x11,
  0xff,
  0xd9,
]);

function cameraJpeg(width = 4032, height = 3024): Uint8Array {
  return concat(
    [0xff, 0xd8],
    exifThumbnail,
    sof(width, height),
    segment(0xc4, new Array(20).fill(0)),
    sos,
    scanData,
    [0xff, 0xd9],
  );
}

function pngChunk(type: string, data: number[] = []): number[] {
  return [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
}
function png(width = 800, height = 600): Uint8Array {
  return concat(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk('IHDR', [...be32(width), ...be32(height), 8, 6, 0, 0, 0]),
    pngChunk('IDAT', new Array(30).fill(3)),
    pngChunk('IEND'),
  );
}

function webp(width = 640, height = 480, extra: number[] = []): Uint8Array {
  const vp8x = [...ascii('VP8X'), ...le32(10), 0x10, 0, 0, 0];
  const w = width - 1;
  const h = height - 1;
  vp8x.push(
    w & 0xff,
    (w >> 8) & 0xff,
    (w >> 16) & 0xff,
    h & 0xff,
    (h >> 8) & 0xff,
    (h >> 16) & 0xff,
  );
  const body = concat(ascii('WEBP'), vp8x, ascii('VP8 '), le32(4), [0, 0, 0, 0], extra);
  return concat(ascii('RIFF'), le32(body.length), body);
}

const box = (type: string, ...body: Array<number[] | Uint8Array>) => {
  const inner = concat(...body);
  return concat(be32(8 + inner.length), ascii(type), inner);
};
const fullBox = (type: string, ...body: Array<number[] | Uint8Array>) =>
  box(type, [0, 0, 0, 0], ...body);
function heic(width = 4032, height = 3024): Uint8Array {
  return concat(
    box('ftyp', ascii('heic'), [0, 0, 0, 0], ascii('mif1'), ascii('heic')),
    fullBox(
      'meta',
      fullBox('hdlr', [0, 0, 0, 0], ascii('pict'), new Array(13).fill(0)),
      box('iprp', box('ipco', fullBox('ispe', be32(width), be32(height)))),
    ),
    box('mdat', new Array(48).fill(0x5a)),
  );
}

/** What a phone appends after a motion photo's picture: a short video, from its ftyp. */
const appendedVideo = concat(
  be32(24),
  ascii('ftypmp42'),
  [0, 0, 0, 0],
  ascii('isommp42'),
  box('mdat', new Array(40).fill(7)),
);
/** A Samsung-style trailer: records with a zero pair, a type, a name length and a name. */
const samsungTrailer = concat(
  [0, 0, 0x30, 0x0a],
  le32(16),
  ascii('MotionPhoto_Data'),
  appendedVideo,
  ascii('SEFT'),
);

describe('pictures: ordinary producers pass', () => {
  it('a camera JPEG, a PNG, a WebP and an iPhone-shaped HEIC pass with no note', () => {
    for (const [bytes, kind] of [
      [cameraJpeg(), 'jpeg'],
      [png(), 'png'],
      [webp(), 'webp'],
      [heic(), 'heic'],
    ] as const) {
      expect(scanWithNotes(bytes, kind), kind).toEqual({ threat: null, notes: [] });
    }
  });

  it('a motion photo (a JPEG and the video after it) passes, its trailer noted by its length', () => {
    const photo = concat(cameraJpeg(), appendedVideo);
    expect(scanWithNotes(photo, 'jpeg')).toEqual({
      threat: null,
      notes: [{ word: 'image_trailer', bytes: appendedVideo.length }],
    });
  });

  it('an Ultra HDR JPEG (a second picture after the first) passes, noted', () => {
    const second = cameraJpeg(1008, 756);
    expect(scanWithNotes(concat(cameraJpeg(), second), 'jpeg')).toEqual({
      threat: null,
      notes: [{ word: 'image_trailer', bytes: second.length }],
    });
  });

  it('a Samsung-style trailer after a JPEG or a HEIC passes, noted', () => {
    expect(scanWithNotes(concat(cameraJpeg(), samsungTrailer), 'jpeg').threat).toBeNull();
    const out = scanWithNotes(concat(heic(), samsungTrailer), 'heic');
    expect(out).toEqual({
      threat: null,
      notes: [{ word: 'image_trailer', bytes: samsungTrailer.length }],
    });
  });

  it('zero padding after a picture is nothing, and is not noted', () => {
    for (const [bytes, kind] of [
      [cameraJpeg(), 'jpeg'],
      [png(), 'png'],
      [heic(), 'heic'],
    ] as const) {
      expect(scanWithNotes(concat(bytes, new Array(4096).fill(0)), kind), kind).toEqual({
        threat: null,
        notes: [],
      });
    }
  });

  it('a picture whose end is not reached is noted, never refused', () => {
    expect(scanWithNotes(cameraJpeg().subarray(0, 60), 'jpeg')).toEqual({
      threat: null,
      notes: [{ word: 'image_structure_unread' }],
    });
  });

  it('a HEIC whose size cannot be read is noted, never refused', () => {
    const noSize = concat(
      box('ftyp', ascii('heic'), [0, 0, 0, 0], ascii('mif1')),
      box('mdat', [1, 2, 3, 4]),
    );
    expect(scanWithNotes(noSize, 'heic')).toEqual({
      threat: null,
      notes: [{ word: 'image_size_unread' }],
    });
  });
});

describe('pictures: a file that begins where the picture ends is refused', () => {
  it.each([
    ['a PDF', '%PDF-1.7\n'],
    ['a script', '#!/bin/sh\n'],
    ['a web page', '<HTML><body>'],
    ['a script tag', '<script>'],
    ['a vector picture', '<svg xmlns="x">'],
  ])('%s after a JPEG', (_what, start) => {
    const out = scanDocumentBytes(
      concat(cameraJpeg(), ascii(start), new Array(20).fill(0x20)),
      'jpeg',
    );
    expect(out?.code).toBe('appended_payload');
  });

  it.each([
    ['gzip', [0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0]],
    ['a compound file', [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]],
    ['a cabinet', [...ascii('MSCF'), 0, 0, 0, 0]],
    ['a Mach-O program', [0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]],
    ['xz', [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]],
  ])('%s after a PNG, a WebP or a HEIC', (_what, start) => {
    expect(scanDocumentBytes(concat(png(), start), 'png')?.code).toBe('appended_payload');
    expect(scanDocumentBytes(concat(webp(), start), 'webp')?.code).toBe('appended_payload');
    expect(scanDocumentBytes(concat(heic(), start), 'heic')?.code).toBe('appended_payload');
  });

  it('an archive after a HEIC or AVIF is refused, also after zero padding', () => {
    const zip = [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00];
    expect(scanDocumentBytes(concat(heic(), zip), 'heic')?.code).toBe('appended_payload');
    expect(scanDocumentBytes(concat(heic(), new Array(64).fill(0), zip), 'avif')?.code).toBe(
      'appended_payload',
    );
  });

  it('an archive or program anywhere after a HEIC or AVIF is refused, as after the other kinds', () => {
    const zip = [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00];
    const elf = [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00];
    for (const payload of [zip, elf]) {
      // Not where the picture ends: after a byte that begins no signature.
      const after = concat([0x01], new Array(32).fill(0x41), payload);
      expect(scanDocumentBytes(concat(heic(), after), 'heic')?.code).toBe('appended_payload');
      expect(scanDocumentBytes(concat(heic(), after), 'avif')?.code).toBe('appended_payload');
      expect(scanDocumentBytes(concat(png(), after), 'png')?.code).toBe('appended_payload');
    }
    // A short signature only counts where the picture ends.
    expect(scanWithNotes(concat(heic(), [0x01], ascii('MZ')), 'heic').threat).toBeNull();
  });

  it('a video after a HEIC (a motion photo) still passes', () => {
    // Its boxes carry on the picture's own chain of boxes.
    expect(scanWithNotes(concat(heic(), appendedVideo), 'heic')).toEqual({ threat: null, notes: [] });
    // Behind a Samsung-style record it is a trailer, noted (and passed above).
    expect(scanWithNotes(concat(heic(), samsungTrailer), 'avif').threat).toBeNull();
  });

  it('the end is found by walking the picture forward from its start', () => {
    // The chunk names inside what follows are not the PNG's.
    const after = concat(ascii('%PDF-1.7\n'), pngChunk('IEND'), [1, 2, 3]);
    expect(scanDocumentBytes(concat(png(), after), 'png')?.code).toBe('appended_payload');
  });

  it('inspectUpload names it a hidden file', () => {
    expect(inspectUpload(concat(png(), ascii('%PDF-1.4')), { accept: ['png'] })).toEqual({
      ok: false,
      family: 'hidden_file',
      code: 'appended_payload',
    });
  });
});

describe('pictures: the pixel ceiling from the header', () => {
  const pngOf = (w: number, h: number) => png(w, h);
  it('over 16384 x 16384 pixels stated is refused as the wrong type, on every kind that states a size', () => {
    expect(scanDocumentBytes(pngOf(16_385, 16_384), 'png')?.code).toBe('image_too_many_pixels');
    expect(scanDocumentBytes(cameraJpeg(65_535, 65_535), 'jpeg')?.code).toBe(
      'image_too_many_pixels',
    );
    expect(scanDocumentBytes(heic(20_000, 20_000), 'heic')?.code).toBe('image_too_many_pixels');
    expect(inspectUpload(pngOf(100_000, 100_000), { accept: ['png'] })).toEqual({
      ok: false,
      family: 'wrong_type',
      code: 'image_too_many_pixels',
    });
  });

  it('a 200 MP sensor, a long panorama and the largest WebP pass, noted as high', () => {
    expect(scanWithNotes(cameraJpeg(16_320, 12_240), 'jpeg')).toEqual({
      threat: null,
      notes: [{ word: 'image_pixels_high' }],
    });
    expect(scanWithNotes(cameraJpeg(65_000, 4_000), 'jpeg').threat).toBeNull();
    expect(scanWithNotes(webp(16_383, 16_383), 'webp').threat).toBeNull();
    expect(16_384 * 16_384).toBe(IMAGE_MAX_PIXELS);
    expect(scanWithNotes(pngOf(16_384, 16_384), 'png').threat).toBeNull();
  });

  it('a phone photo is not noted', () => {
    expect(scanWithNotes(cameraJpeg(8064, 6048), 'jpeg').notes).toEqual([]);
  });
});

describe('pictures: a HEIC or AVIF must open with an ftyp that fits', () => {
  it('one that does not is refused as the wrong type', () => {
    const bad = concat(be32(4000), ascii('ftypheic'), [0, 0, 0, 0], ascii('mif1'));
    expect(scanDocumentBytes(bad, 'heic')?.code).toBe('image_malformed');
    expect(inspectUpload(bad, { accept: ['heic', 'avif'] })).toMatchObject({
      ok: false,
      family: 'wrong_type',
    });
  });
});

// ═══════════════════ PDF streams read by their own dictionary ═══════════════════

const SCRIPT = '<< /S /JavaScript /JS (app.alert(1)) >>';

function pdfObject(n: number, dict: string, data: Uint8Array | number[]): Uint8Array {
  return concat(ascii(`${n} 0 obj\n${dict}\nstream\n`), data, ascii('\nendstream\nendobj\n'));
}
function pdf(...objects: Array<Uint8Array | number[]>): Uint8Array {
  return concat(
    ascii('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
    ...objects,
    ascii('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
  );
}

/** LZW as ISO 32000-1, 7.4.4 writes it (codes of 9 to 12 bits, a clear code first, early change). */
function lzwEncode(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  let buffer = 0;
  let held = 0;
  let width = 9;
  const write = (code: number) => {
    buffer = (buffer << width) | code;
    held += width;
    while (held >= 8) {
      out.push((buffer >>> (held - 8)) & 0xff);
      held -= 8;
    }
    buffer &= (1 << held) - 1;
  };
  const table = new Map<string, number>();
  let next = 258;
  write(256);
  let w = '';
  for (const byte of input) {
    const c = String.fromCharCode(byte);
    if (w === '') {
      w = c;
      continue;
    }
    if (table.has(w + c)) {
      w += c;
      continue;
    }
    write(w.length === 1 ? w.charCodeAt(0) : table.get(w)!);
    if (next < 4096) {
      table.set(w + c, next);
      next += 1;
      if (next >= 1 << width && width < 12) width += 1;
    }
    w = c;
  }
  if (w !== '') write(w.length === 1 ? w.charCodeAt(0) : table.get(w)!);
  write(257);
  if (held > 0) out.push((buffer << (8 - held)) & 0xff);
  return Uint8Array.from(out);
}

/**
 * The LZW codes of a long run of one byte, packed as lzwEncode packs them
 * (a run is the input that makes each code stand for the most bytes).
 */
function lzwRunOf(byte: number, length: number): Uint8Array {
  // Each code stands for the longest run in the table (code 256 + n for a run
  // of n), and each but the last adds the run one longer, until the table is full.
  const codes: number[] = [];
  let left = length;
  let longest = 1;
  while (left > 0) {
    const take = Math.min(left, longest);
    codes.push(take === 1 ? byte : 256 + take);
    left -= take;
    if (left > 0 && 256 + longest + 1 <= 4095) longest += 1;
  }
  const out: number[] = [];
  let buffer = 0;
  let held = 0;
  let width = 9;
  let next = 258;
  const write = (code: number) => {
    buffer = (buffer << width) | code;
    held += width;
    while (held >= 8) {
      out.push((buffer >>> (held - 8)) & 0xff);
      held -= 8;
    }
    buffer &= (1 << held) - 1;
  };
  write(256);
  codes.forEach((code, i) => {
    write(code);
    if (i < codes.length - 1 && next < 4096) {
      next += 1;
      if (next >= 1 << width && width < 12) width += 1;
    }
  });
  write(257);
  if (held > 0) out.push((buffer << (8 - held)) & 0xff);
  return Uint8Array.from(out);
}

/** RunLength as ISO 32000-1, 7.4.5 writes it, one byte per run, then the end code. */
function runLengthEncode(input: Uint8Array): Uint8Array {
  return concat(...[...input].map((b) => [0, b]), [128]);
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A zlib stream of a stored block holding `stored` and then `compressed`, deflated. */
function zlibStoredThenDeflated(stored: Uint8Array, compressed: Uint8Array): Uint8Array {
  const len = stored.length;
  return concat(
    [0x78, 0x01],
    [0x00, len & 0xff, len >> 8, ~len & 0xff, (~len >> 8) & 0xff],
    stored,
    new Uint8Array(deflateRawSync(Buffer.from(compressed))),
    be32(adler32(concat(stored, compressed))),
  );
}

describe('PDF: LZW and RunLength streams are decoded and read', () => {
  it('the LZW reader matches the example the PDF standard gives', () => {
    // ISO 32000-1, 7.4.4.2: 45 45 45 45 45 65 45 45 45 66 encodes to these bytes.
    expect([...lzwEncode(Uint8Array.from([45, 45, 45, 45, 45, 65, 45, 45, 45, 66]))]).toEqual([
      0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01,
    ]);
  });

  it('a script name inside an LZW stream is refused', () => {
    const doc = pdf(pdfObject(3, '<< /Filter /LZWDecode >>', lzwEncode(bytesOf(SCRIPT))));
    expect(Buffer.from(doc).toString('latin1')).not.toContain('JavaScript');
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('read past the change to longer codes', () => {
    const random = seeded(7);
    const filler = Uint8Array.from({ length: 3000 }, () => 0x41 + Math.floor(random() * 26));
    const doc = pdf(
      pdfObject(3, '<< /Filter /LZW /Length 99 >>', lzwEncode(concat(filler, bytesOf(SCRIPT)))),
    );
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('a script name inside a RunLength stream is refused', () => {
    const doc = pdf(
      pdfObject(3, '<< /Filter /RunLengthDecode >>', runLengthEncode(bytesOf(SCRIPT))),
    );
    expect(Buffer.from(doc).toString('latin1')).not.toContain('JavaScript');
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('a chain of filters is read in the order named', () => {
    const inner = lzwEncode(new Uint8Array(deflateSync(Buffer.from(SCRIPT))));
    // Deflated, then LZW-coded: /Filter names the decoding order, LZW first.
    const doc = pdf(pdfObject(3, '<< /Filter [/LZWDecode /FlateDecode] >>', inner));
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });
});

describe('PDF: a stream is read by the length its dictionary states', () => {
  const filler = bytesOf('q 1 0 0 1 0 0 cm endstream Q '.repeat(4));
  const data = zlibStoredThenDeflated(filler, bytesOf(SCRIPT));

  it('a direct /Length', () => {
    const doc = pdf(pdfObject(3, `<< /Filter /FlateDecode /Length ${data.length} >>`, data));
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('a /Length that refers to another object', () => {
    const doc = pdf(
      pdfObject(3, '<< /Filter /FlateDecode /Length 4 0 R >>', data),
      ascii(`4 0 obj\n${data.length}\nendobj\n`),
    );
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('no /Length at all: the data is read on to where it ends', () => {
    const doc = pdf(pdfObject(3, '<< /Filter /FlateDecode >>', data));
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });
});

describe('PDF: Flate as readers take it', () => {
  it('a stream whose checksum does not match is still read', () => {
    const good = new Uint8Array(deflateSync(Buffer.from(SCRIPT)));
    const bad = concat(good.subarray(0, good.length - 4), [1, 2, 3, 4]);
    expect(
      scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /FlateDecode >>', bad)), 'pdf')?.code,
    ).toBe('pdf_javascript');
  });

  it('deflate data with no zlib header is still read', () => {
    const raw = new Uint8Array(deflateRawSync(Buffer.from(SCRIPT)));
    expect(scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /Fl >>', raw)), 'pdf')?.code).toBe(
      'pdf_javascript',
    );
  });
});

describe('PDF: the one refusal, and only it', () => {
  // Bytes no reader can take as Flate (a reserved block type first) or as LZW (a code no table holds yet).
  const unreadable = concat([0xff, 0xff], noise(seeded(3), 62));

  it('a stream whose own dictionary names a text filter, holding data no reading decodes, could not be checked', () => {
    for (const filter of ['/FlateDecode', '/LZWDecode', '[/FlateDecode /DCTDecode]']) {
      const doc = pdf(pdfObject(3, `<< /Filter ${filter} /Length 64 >>`, unreadable));
      expect(
        scanDocumentBytes(doc, 'pdf', { unreadableStreamMode: 'refuse' })?.code,
        filter,
      ).toBe('pdf_unreadable_stream');
    }
  });

  it('in record mode the same file is accepted, with one note and no refusal', () => {
    expect(PDF_UNREADABLE_STREAM_MODE).toBe('record');
    for (const filter of ['/FlateDecode', '/LZWDecode', '[/FlateDecode /DCTDecode]']) {
      const doc = pdf(pdfObject(3, `<< /Filter ${filter} /Length 64 >>`, unreadable));
      const notes: ScanNote[] = [];
      expect(scanDocumentBytes(doc, 'pdf', { notes, unreadableStreamMode: 'record' }), filter).toBeNull();
      expect(notes.filter((n) => n.word === 'pdf_unreadable_stream')).toHaveLength(1);
      // The default (the constant) behaves as record.
      expect(scanDocumentBytes(doc, 'pdf')).toBeNull();
    }
    expect(
      inspectUpload(pdf(pdfObject(3, '<< /Filter /FlateDecode >>', unreadable)), {
        accept: ['pdf'],
      }).ok,
    ).toBe(true);
  });

  it('never a picture, an image filter, a stream with no filter, or one with no dictionary', () => {
    for (const dict of [
      '<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /Filter /FlateDecode /Length 64 >>',
      '<< /Width 8 /Height 8 /BitsPerComponent 1 /Filter [/FlateDecode /CCITTFaxDecode] >>',
      '<< /Filter /DCTDecode /Length 64 >>',
      '<< /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 8 >> >>',
      '<< /Filter /JPXDecode >>',
      '<< /Length 64 >>',
    ]) {
      expect(scanDocumentBytes(pdf(pdfObject(3, dict, unreadable)), 'pdf'), dict).toBeNull();
    }
    const bare = concat(ascii('%PDF-1.7\nstream\n'), unreadable, ascii('\nendstream\n%%EOF\n'));
    expect(scanDocumentBytes(bare, 'pdf')).toBeNull();
  });

  it('an empty stream, or one of white space, is not refused', () => {
    expect(
      scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /FlateDecode /Length 0 >>', [])), 'pdf'),
    ).toBeNull();
    expect(
      scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /LZWDecode >>', ascii('   \r\n  '))), 'pdf'),
    ).toBeNull();
  });

  it('a stream that decodes in part is read in part, not refused', () => {
    const cut = new Uint8Array(
      deflateSync(Buffer.from('BT (Order 1001) Tj ET '.repeat(50))),
    ).subarray(0, 40);
    expect(
      scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /FlateDecode >>', cut)), 'pdf'),
    ).toBeNull();
    const lzwCut = lzwEncode(bytesOf('BT (Order 1001) Tj ET '.repeat(50))).subarray(0, 60);
    expect(
      scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /LZWDecode >>', lzwCut)), 'pdf'),
    ).toBeNull();
  });
});

/** ASCII85 as ISO 32000-1, 7.4.3 writes it, for input whose length is a multiple of four (no `z`). */
function ascii85Encode(input: Uint8Array): string {
  let out = '';
  for (let at = 0; at < input.length; at += 4) {
    let v = ((input[at]! << 24) | (input[at + 1]! << 16) | (input[at + 2]! << 8) | input[at + 3]!) >>> 0;
    const group: string[] = [];
    for (let k = 0; k < 5; k += 1) {
      group.unshift(String.fromCharCode((v % 85) + 0x21));
      v = Math.floor(v / 85);
    }
    out += group.join('');
  }
  return out;
}

describe('PDF: a stream written as hex or ASCII85 text, read from the same start to several ends', () => {
  const script = bytesOf(SCRIPT.padEnd(Math.ceil(SCRIPT.length / 4) * 4, ' '));

  it('the encoder writes what the decoder reads', () => {
    const doc = pdf(pdfObject(3, '<< /Filter /ASCII85Decode >>', ascii(`${ascii85Encode(script)}~>`)));
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('ASCII85 text holding the word endstream is read on to its own end marker', () => {
    // The letters of the keyword are ASCII85 characters, so the text goes on past it.
    const data = ascii(`${ascii85Encode(script)} endstream A~>`);
    for (const dict of ['<< /Filter /ASCII85Decode >>', `<< /Filter /A85 /Length ${data.length} >>`]) {
      expect(scanDocumentBytes(pdf(pdfObject(3, dict, data)), 'pdf')?.code, dict).toBe('pdf_javascript');
    }
  });

  it('hex text first in a chain is read through the rest of the chain', () => {
    const hex = Buffer.from(runLengthEncode(bytesOf(SCRIPT))).toString('hex');
    const doc = pdf(pdfObject(3, '<< /Filter [/AHx /RL] >>', ascii(`${hex}>`)));
    expect(scanDocumentBytes(doc, 'pdf')?.code).toBe('pdf_javascript');
  });

  it('a hex stream that reads in full passes with no note', () => {
    const doc = pdf(pdfObject(3, '<< /Filter /ASCIIHexDecode >>', ascii(`${Buffer.from('BT (1001) Tj ET').toString('hex')}>`)));
    expect(scanWithNotes(doc, 'pdf')).toEqual({ threat: null, notes: [] });
  });
});

describe('PDF: what is noted and never refused', () => {
  it.each([
    ['an XFA form', '<< /AcroForm << /XFA 9 0 R >> >>', 'pdf_xfa_form'],
    ['a go-to-remote action', '<< /A << /S /GoToR /F (other.pdf) >> >>', 'pdf_remote_action'],
    [
      'a form submission',
      '<< /A << /S /SubmitForm /F (https://vendor.example/) >> >>',
      'pdf_remote_action',
    ],
    [
      'a JBIG2 picture',
      '<< /Subtype /Image /Width 8 /Height 8 /Filter /JBIG2Decode >>',
      'pdf_image_codec',
    ],
    ['a JPEG 2000 picture', '<< /Filter /JPXDecode >>', 'pdf_image_codec'],
  ])('%s', (_what, dict, word) => {
    const { threat, notes } = scanWithNotes(pdf(ascii(`5 0 obj\n${dict}\nendobj\n`)), 'pdf');
    expect(threat).toBeNull();
    expect(notes).toEqual([{ word }]);
  });

  it('an open action and additional actions are neither refused nor noted', () => {
    const doc = pdf(ascii('5 0 obj\n<< /OpenAction [3 0 R /Fit] /AA << /O 6 0 R >> >>\nendobj\n'));
    expect(scanWithNotes(doc, 'pdf')).toEqual({ threat: null, notes: [] });
  });
});

describe('PDF: ordinary producers pass', () => {
  const content = (text: string) => new Uint8Array(deflateSync(Buffer.from(text)));
  const jpegLike = concat([0xff, 0xd8, 0xff, 0xe0], noise(seeded(11), 300), [0xff, 0xd9]);

  it('an office suite: indirect lengths, a font program, a JPEG picture, an object stream and an xref stream', () => {
    const page = content('BT /F1 12 Tf 72 720 Td (Purchase order 1001) Tj ET');
    const font = content('\x00\x01\x00\x00 glyph outlines '.repeat(30));
    const objStm = content(
      '6 0 7 40 << /Type /Font /Subtype /TrueType /BaseFont /ABCDEF+Arial >> << /Type /FontDescriptor >>',
    );
    const xref = content('\x01\x00\x00\x00\x10\x00\x00');
    const doc = pdf(
      pdfObject(3, '<< /Length 4 0 R /Filter /FlateDecode >>', page),
      ascii(`4 0 obj\n${page.length}\nendobj\n`),
      pdfObject(5, `<< /Length ${font.length} /Filter /FlateDecode /Length1 4000 >>`, font),
      pdfObject(
        8,
        `<< /Type /XObject /Subtype /Image /Width 100 /Height 80 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /DCTDecode /Length ${jpegLike.length} >>`,
        jpegLike,
      ),
      pdfObject(
        9,
        `<< /Type /ObjStm /N 2 /First 10 /Filter /FlateDecode /Length ${objStm.length} >>`,
        objStm,
      ),
      pdfObject(
        10,
        `<< /Type /XRef /W [1 4 2] /Size 11 /Filter /FlateDecode /DecodeParms << /Columns 7 /Predictor 12 >> /Length ${xref.length} >>`,
        xref,
      ),
    );
    expect(scanWithNotes(doc, 'pdf')).toEqual({ threat: null, notes: [] });
  });

  it("Word's export: no spaces between names, CRLF after the keyword", () => {
    const page = content('q 0.5 0 0 0.5 0 0 cm BT /F1 11 Tf (Invoice) Tj ET Q');
    const doc = pdf(
      concat(
        ascii(`3 0 obj\r\n<</Filter/FlateDecode/Length ${page.length}>>\r\nstream\r\n`),
        page,
        ascii('\r\nendstream\r\nendobj\r\n'),
      ),
    );
    expect(scanWithNotes(doc, 'pdf')).toEqual({ threat: null, notes: [] });
  });

  it("a browser's print to PDF", () => {
    const page = content(
      '1 0 0 -1 0 792 cm q 0 0 612 792 re W n BT /F4 16 Tf (Delivery note) Tj ET Q',
    );
    const doc = pdf(pdfObject(3, `<< /Filter /FlateDecode /Length ${page.length} >>`, page));
    expect(scanWithNotes(doc, 'pdf')).toEqual({ threat: null, notes: [] });
  });

  it('a scanner: CCITT and JPEG pictures, a JBIG2 picture with its globals, an old LZW page', () => {
    const page = lzwEncode(bytesOf('q 612 0 0 792 0 0 cm /Im0 Do Q'));
    const doc = pdf(
      pdfObject(3, `<< /Filter /LZWDecode /Length ${page.length} >>`, page),
      pdfObject(
        4,
        '<< /Type /XObject /Subtype /Image /Width 2550 /Height 3300 /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 2550 >> >>',
        noise(seeded(5), 200),
      ),
      pdfObject(
        5,
        '<< /Type /XObject /Subtype /Image /Width 1275 /Height 1650 /Filter /DCTDecode >>',
        jpegLike,
      ),
      pdfObject(6, '<< /Filter /JBIG2Decode /Length 7 0 R >>', noise(seeded(6), 120)),
      ascii('7 0 obj\n120\nendobj\n'),
      pdfObject(
        8,
        '<< /Type /XObject /Subtype /Image /Width 2550 /Height 3300 /Filter /JBIG2Decode /DecodeParms << /JBIG2Globals 6 0 R >> >>',
        noise(seeded(8), 160),
      ),
    );
    expect(scanWithNotes(doc, 'pdf')).toEqual({
      threat: null,
      notes: [{ word: 'pdf_image_codec' }],
    });
  });

  it('a seeded noise corpus: pictures and fonts of random bytes, and text streams that decode, are never refused', () => {
    const random = seeded(20261128);
    const pictureDicts = [
      '<< /Subtype /Image /Width 9 /Height 9 /Filter /FlateDecode >>',
      '<< /Type /XObject /Subtype /Image /Width 9 /Height 9 /Filter [/FlateDecode /DCTDecode] >>',
      '<< /Filter /DCTDecode >>',
      '<< /Filter /CCITTFaxDecode >>',
      '<< /Filter /JBIG2Decode >>',
      '<< /Filter /JPXDecode >>',
      '<< /Length1 900 >>',
      '<< >>',
    ];
    const textStream = (n: number): Uint8Array => {
      const text = Buffer.from(
        `BT (${Math.floor(random() * 1e9)}) Tj ET `.repeat(1 + Math.floor(random() * 20)),
      );
      switch (n % 5) {
        case 0:
          return pdfObject(n, '<< /Filter /FlateDecode >>', new Uint8Array(deflateSync(text)));
        case 1:
          return pdfObject(n, '<< /Filter /LZWDecode >>', lzwEncode(new Uint8Array(text)));
        case 2:
          return pdfObject(
            n,
            '<< /Filter /RunLengthDecode >>',
            runLengthEncode(new Uint8Array(text)),
          );
        case 3:
          return pdfObject(n, '<< /Filter /ASCIIHexDecode >>', ascii(`${text.toString('hex')}>`));
        default:
          return pdfObject(
            n,
            '<< /Filter [/ASCIIHexDecode /FlateDecode] >>',
            ascii(`${deflateSync(text).toString('hex')}>`),
          );
      }
    };
    for (let file = 0; file < 150; file += 1) {
      const objects: Uint8Array[] = [];
      for (let n = 3; n < 11; n += 1) {
        if (random() < 0.5) {
          const dict = pictureDicts[Math.floor(random() * pictureDicts.length)]!;
          objects.push(pdfObject(n, dict, noise(random, 16 + Math.floor(random() * 500))));
        } else {
          objects.push(textStream(n));
        }
      }
      const doc = pdf(...objects);
      const { inspection } = inspectUploadWithNotes(doc, { accept: ['pdf'] });
      expect(inspection.ok, `noise file ${file}`).toBe(true);
    }
  });
});

// ═══════════════════ the budgets ═══════════════════

describe('stage 6d stays inside the scan budgets', () => {
  it('LZW that expands past the per-stream ceiling is refused, not followed', () => {
    // The packing matches the encoder's on a shorter run.
    expect([...lzwRunOf(0x20, 5000)]).toEqual([...lzwEncode(new Uint8Array(5000).fill(0x20))]);
    const run = lzwRunOf(0x20, 40 * 1024 * 1024);
    expect(run.length).toBeLessThan(64 * 1024);
    const started = performance.now();
    expect(scanDocumentBytes(pdf(pdfObject(3, '<< /Filter /LZWDecode >>', run)), 'pdf')?.code).toBe(
      'pdf_scan_limit',
    );
    expect(performance.now() - started).toBeLessThan(SCAN_TIME_BUDGET_MS);
  });

  it('the dictionary reads and decodes count against the work budget, linearly in the file', () => {
    const objects = Array.from({ length: 2000 }, (_, i) =>
      pdfObject(
        i + 3,
        `<< /Filter /LZWDecode /Length ${i + 99} 0 R /Pad [${'1 '.repeat(200)}] >>`,
        lzwEncode(bytesOf(`BT (${i}) Tj ET`)),
      ),
    );
    const doc = pdf(...objects);
    const started = performance.now();
    expect(scanDocumentBytes(doc, 'pdf', { workBudgetBytes: 12 * doc.length })).toBeNull();
    expect(performance.now() - started).toBeLessThan(SCAN_TIME_BUDGET_MS);
    expect(scanDocumentBytes(doc, 'pdf', { workBudgetBytes: 2 * doc.length })?.code).toBe(
      'scan_budget',
    );
  });

  it('every reading of a stream is charged before it runs, whether or not it decodes', () => {
    const junk = concat([0xff, 0xff], noise(seeded(5), 64 * 1024 - 2));
    for (const filter of ['/LZWDecode', '/FlateDecode']) {
      const doc = pdf(pdfObject(3, `<< /Filter ${filter} >>`, junk));
      // The document's own passes and its object index, the dictionary, and
      // nothing for the stream: the first reading is refused before it runs.
      const passes = 4 * doc.length + 4096;
      expect(scanDocumentBytes(doc, 'pdf', { workBudgetBytes: passes })?.code, filter).toBe('scan_budget');
      // Room for one reading of the stream but not for the second way of reading it.
      expect(
        scanDocumentBytes(doc, 'pdf', { workBudgetBytes: passes + junk.length })?.code,
        filter,
      ).toBe('scan_budget');
      const notes: ScanNote[] = [];
      expect(scanDocumentBytes(doc, 'pdf', { notes }), filter).toBeNull();
      expect(notes.map((n) => n.word)).toEqual(['pdf_unreadable_stream']);
    }
  });

  it('text that stops being the filter alphabet before each endstream is decoded once, not once for each reading', () => {
    for (const [filter, alphabet] of [
      ['ASCIIHexDecode', '0123456789abcdef'],
      ['ASCII85Decode', '!#$%&*+-0123456789ABCDEFGHIJ'],
    ] as const) {
      const filler = Uint8Array.from({ length: 256 * 1024 }, (_, i) => alphabet.charCodeAt(i % alphabet.length));
      const data = concat(filler, ascii('v'), ascii('v endstream '.repeat(8)));
      const doc = pdf(pdfObject(3, `<< /Filter /${filter} /Length ${data.length + 20} >>`, data));
      // Ten readings (by keyword, by /Length, and on past eight endstream
      // keywords) would cost ten times the stream; one decode answers them all.
      const once = 4 * doc.length + 1.5 * filler.length;
      const notes: ScanNote[] = [];
      expect(scanDocumentBytes(doc, 'pdf', { notes, workBudgetBytes: once }), filter).toBeNull();
      expect(notes.map((n) => n.word)).toEqual(['pdf_unreadable_stream']);
      expect(
        scanDocumentBytes(doc, 'pdf', { workBudgetBytes: 4 * doc.length + 0.5 * filler.length })?.code,
        filter,
      ).toBe('scan_budget');
    }
  });

  it('text that is the filter alphabet to the end of the file is decoded at most twice', () => {
    const alphabet = '!#$%&*+-0123456789ABCDEFGHIJ';
    const filler = Uint8Array.from({ length: 256 * 1024 }, (_, i) => alphabet.charCodeAt(i % alphabet.length));
    const doc = concat(
      ascii('%PDF-1.7\n1 0 obj\n<< /Filter /ASCII85Decode >>\nstream\n'),
      filler,
      ascii(' A endstream'.repeat(9)),
      ascii('\n%%EOF\n'),
    );
    const notes: ScanNote[] = [];
    expect(
      scanDocumentBytes(doc, 'pdf', { notes, workBudgetBytes: 4 * doc.length + 2.5 * filler.length }),
    ).toBeNull();
    expect(notes.map((n) => n.word)).toEqual(['pdf_unreadable_stream']);
  });

  it('many object headers before each stream: each read at most once, and inside the time budget', () => {
    const headers = Array.from(
      { length: 8 },
      (_, k) => `${k + 900} 0 obj\n<< /A [${'0 '.repeat(2000)}] >>\nendobj\n`,
    ).join('');
    const objects = Array.from({ length: 400 }, (_, i) =>
      concat(
        ascii(headers),
        pdfObject(
          i + 3,
          '<< /Filter /FlateDecode >>',
          new Uint8Array(deflateSync(Buffer.from(`(${i})`))),
        ),
      ),
    );
    const doc = pdf(...objects);
    const started = performance.now();
    expect(scanDocumentBytes(doc, 'pdf')).toBeNull();
    expect(performance.now() - started).toBeLessThan(SCAN_TIME_BUDGET_MS);
  });

  it('a picture walk reads the file once: a JPEG of a million empty segments, a PNG of a million chunks', () => {
    const comments = new Uint8Array(4 << 20);
    for (let at = 0; at < comments.length; at += 4) comments.set([0xff, 0xfe, 0x00, 0x02], at);
    const jpeg = concat([0xff, 0xd8], comments, sof(8, 8), [0xff, 0xd9]);
    let started = performance.now();
    expect(scanDocumentBytes(jpeg, 'jpeg', { workBudgetBytes: 3 * jpeg.length })).toBeNull();
    expect(performance.now() - started).toBeLessThan(SCAN_TIME_BUDGET_MS);
    const chunks = new Uint8Array(12 << 20);
    for (let at = 0; at < chunks.length; at += 12) chunks.set(pngChunk('tEXt'), at);
    const many = concat(png().subarray(0, 33), chunks, pngChunk('IEND'));
    started = performance.now();
    expect(scanWithNotes(many, 'png')).toEqual({
      threat: null,
      notes: [{ word: 'image_structure_unread' }],
    });
    expect(performance.now() - started).toBeLessThan(SCAN_TIME_BUDGET_MS);
  });
});
