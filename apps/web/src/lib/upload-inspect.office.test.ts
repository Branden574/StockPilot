import { deflateRawSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { SCAN_TIME_BUDGET_MS } from './document-threat-scan';
import {
  inspectOfficeContainer,
  inspectOfficeParts,
  inspectUpload,
  inspectUploadWithNotes,
  MAX_OFFICE_EXPANDED_BYTES,
  MAX_OFFICE_PART_EXPANDED_BYTES,
  sniffUploadKind,
  type UploadNote,
} from './upload-inspect';

// ---------------------------------------------------------------------------
// Part 6, stage 6d: what a Word or Excel file expands to is bounded before any
// parser sees it, and the directory checked is the one the parsers read.
// Every file is a tiny made-up ZIP built here (the repository is public);
// the large ones are runs of one byte that deflate to a few kilobytes.
//
// Ordinary writers modelled: Word and Excel (deflated parts, sizes in the
// local headers), a streaming writer such as Apache POI or LibreOffice (data
// descriptors: zero sizes in the local headers, the real ones in the
// directory), a writer that adds a ZIP64 extra field with ordinary sizes,
// and a file with an archive comment.
// ---------------------------------------------------------------------------

const ascii = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));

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

interface Part {
  name: string;
  /** The part's bytes, or a run of one byte this long (built deflated, never held whole). */
  body: string | { run: number; byte?: number };
  stored?: boolean;
  /** The expanded size the directory states, when it is not the true one. */
  statedSize?: number;
  /** Sizes after the data (bit 3), as streaming writers put them. */
  descriptor?: boolean;
  /** A ZIP64 extra field (id 1) in the central record: the given fields, the 32-bit ones set to all ones. */
  zip64?: { uncompressed?: [low: number, high: number] };
  /** A ZIP64 extra field holding nothing a 32-bit field asks for. */
  zip64Ordinary?: boolean;
}

const runCache = new Map<string, Uint8Array>();
function deflatedRun(length: number, byte: number): Uint8Array {
  const key = `${length}:${byte}`;
  let out = runCache.get(key);
  if (!out) {
    out = new Uint8Array(deflateRawSync(Buffer.alloc(length, byte), { level: 1 }));
    runCache.set(key, out);
  }
  return out;
}

function zip(
  parts: Part[],
  opts: { comment?: Uint8Array; gapBeforeEnd?: number; countLess?: number } = {},
): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const p of parts) {
    const name = ascii(p.name);
    let data: Uint8Array;
    let size: number;
    if (typeof p.body === 'string') {
      const raw = ascii(p.body);
      size = raw.length;
      data = p.stored ? raw : new Uint8Array(deflateRawSync(Buffer.from(raw)));
    } else {
      size = p.body.run;
      data = deflatedRun(p.body.run, p.body.byte ?? 0x20);
    }
    const stated = p.statedSize ?? size;
    const method = p.stored ? 0 : 8;
    const flags = p.descriptor ? 0x08 : 0;
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, p.descriptor ? 0 : data.length, true);
    lv.setUint32(22, p.descriptor ? 0 : stated, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const descriptor = new Uint8Array(p.descriptor ? 16 : 0);
    if (p.descriptor) {
      const dv = new DataView(descriptor.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(8, data.length, true);
      dv.setUint32(12, stated, true);
    }
    let extra = new Uint8Array(0);
    if (p.zip64) {
      const [low, high] = p.zip64.uncompressed ?? [stated, 0];
      extra = new Uint8Array(12);
      const ev = new DataView(extra.buffer);
      ev.setUint16(0, 1, true);
      ev.setUint16(2, 8, true);
      ev.setUint32(4, low, true);
      ev.setUint32(8, high, true);
    } else if (p.zip64Ordinary) {
      extra = new Uint8Array(20);
      const ev = new DataView(extra.buffer);
      ev.setUint16(0, 1, true);
      ev.setUint16(2, 16, true);
      ev.setUint32(4, stated, true);
      ev.setUint32(12, data.length, true);
    }
    const central = new Uint8Array(46 + name.length + extra.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 45, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, p.zip64 ? 0xffffffff : stated, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, extra.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    central.set(extra, 46 + name.length);
    locals.push(local, data, descriptor);
    centrals.push(central);
    offset += local.length + data.length + descriptor.length;
  }
  const cd = concat(...centrals);
  const comment = opts.comment ?? new Uint8Array(0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  const count = parts.length - (opts.countLess ?? 0);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, cd.length, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, comment.length, true);
  const gap = new Uint8Array(opts.gapBeforeEnd ?? 0);
  return concat(...locals, cd, gap, end, comment);
}

const TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>';
const RELS =
  '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="word/document.xml"/></Relationships>';

const wordParts = (extra: Part[] = [], options: Partial<Part> = {}): Part[] => [
  { name: '[Content_Types].xml', body: TYPES, ...options },
  { name: '_rels/.rels', body: RELS, ...options },
  {
    name: 'word/document.xml',
    body: '<w:document><w:body><w:p><w:r><w:t>9780306406157</w:t></w:r></w:p></w:body></w:document>',
    ...options,
  },
  { name: 'word/styles.xml', body: '<w:styles/>', ...options },
  { name: 'docProps/core.xml', body: '<cp:coreProperties/>', ...options },
  ...extra,
];
const excelParts = (extra: Part[] = [], options: Partial<Part> = {}): Part[] => [
  { name: '[Content_Types].xml', body: TYPES, ...options },
  { name: '_rels/.rels', body: RELS, ...options },
  {
    name: 'xl/workbook.xml',
    body: '<workbook><sheets><sheet name="Titles" sheetId="1"/></sheets></workbook>',
    ...options,
  },
  {
    name: 'xl/worksheets/sheet1.xml',
    body: `<worksheet><sheetData>${'<row><c t="s"><v>0</v></c></row>'.repeat(200)}</sheetData></worksheet>`,
    ...options,
  },
  { name: 'xl/sharedStrings.xml', body: '<sst><si><t>9780306406157</t></si></sst>', ...options },
  ...extra,
];

function verdict(bytes: Uint8Array, kind: 'docx' | 'xlsx') {
  const notes: UploadNote[] = [];
  return { result: inspectOfficeParts(bytes, kind, undefined, notes), notes };
}

describe('Word and Excel files from ordinary writers pass, with nothing noted', () => {
  it.each([
    ['Word', () => zip(wordParts()), 'docx'],
    ['Excel', () => zip(excelParts()), 'xlsx'],
    [
      'a streaming writer (data descriptors)',
      () => zip(excelParts([], { descriptor: true })),
      'xlsx',
    ],
    [
      'a writer that adds ordinary ZIP64 extra fields',
      () => zip(wordParts([], { zip64Ordinary: true })),
      'docx',
    ],
    [
      'an archive comment',
      () => zip(wordParts(), { comment: ascii('written by an office suite') }),
      'docx',
    ],
    [
      'a stored part',
      () =>
        zip(
          wordParts([
            { name: 'word/media/image1.png', body: 'not really a picture', stored: true },
          ]),
        ),
      'docx',
    ],
    [
      'a part stated in a ZIP64 field',
      () => zip(wordParts([{ name: 'word/fontTable.xml', body: '<w:fonts/>', zip64: {} }])),
      'docx',
    ],
  ] as const)('%s', (_what, build, kind) => {
    const bytes = build();
    expect(verdict(bytes, kind)).toEqual({ result: { ok: true }, notes: [] });
    expect(inspectUpload(bytes, { accept: [kind] })).toMatchObject({ ok: true, kind });
  });

  it('a large honest sheet (a 20 MiB part) passes', () => {
    const bytes = zip(
      excelParts([{ name: 'xl/worksheets/sheet2.xml', body: { run: 20 * 1024 * 1024 } }]),
    );
    expect(inspectUpload(bytes, { accept: ['xlsx'] })).toMatchObject({ ok: true });
  });
});

describe('the expansion ceilings', () => {
  it('a part that states more than the part ceiling could not be checked, before anything is inflated', () => {
    const big = zip(
      wordParts([
        { name: 'word/media/big.xml', body: 'x', statedSize: MAX_OFFICE_PART_EXPANDED_BYTES + 1 },
      ]),
    );
    expect(inspectOfficeContainer(big, 'docx')).toEqual({
      ok: false,
      family: 'could_not_check',
      code: 'office_too_large',
    });
    expect(inspectUpload(big, { accept: ['docx'] })).toEqual({
      ok: false,
      family: 'could_not_check',
      code: 'office_too_large',
    });
  });

  it('parts that state more than the whole ceiling between them could not be checked', () => {
    const third = Math.floor(MAX_OFFICE_EXPANDED_BYTES / 3) + 1024;
    const parts = [1, 2, 3].map((i) => ({
      name: `xl/worksheets/big${i}.xml`,
      body: 'x',
      statedSize: third,
    }));
    expect(inspectOfficeContainer(zip(excelParts(parts)), 'xlsx')).toMatchObject({
      code: 'office_too_large',
    });
  });

  it('a part that expands past the size it states is refused when it passes it', () => {
    const liar = zip(
      excelParts([
        { name: 'xl/worksheets/sheet9.xml', body: { run: 64 * 1024 * 1024 }, statedSize: 1024 },
      ]),
    );
    // From the directory alone it states nothing large…
    expect(inspectOfficeContainer(liar, 'xlsx')).toEqual({ ok: true });
    // …and the inflate stops one byte past what it states.
    const started = performance.now();
    expect(inspectUpload(liar, { accept: ['xlsx'] })).toEqual({
      ok: false,
      family: 'could_not_check',
      code: 'office_too_large',
    });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('an unusual expansion for the file size alone is noted, never refused', () => {
    const dense = zip(wordParts([{ name: 'word/document2.xml', body: { run: 8 * 1024 * 1024 } }]));
    const { inspection, notes } = inspectUploadWithNotes(dense, { accept: ['docx'] });
    expect(inspection).toMatchObject({ ok: true });
    expect(notes).toEqual([{ word: 'office_high_ratio', bytes: expect.any(Number) }]);
    expect(notes[0]!.bytes).toBeGreaterThan(8 * 1024 * 1024);
  });

  it('a part that does not inflate is noted, not refused (the parsers fail on it the same way)', () => {
    const bytes = zip(wordParts([{ name: 'word/header1.xml', body: 'x' }]));
    // The part's one deflated byte becomes a reserved block type.
    const localAt = findLocal(bytes, 'word/header1.xml');
    bytes[localAt + 30 + 'word/header1.xml'.length] = 0xff;
    expect(verdict(bytes, 'docx')).toEqual({
      result: { ok: true },
      notes: [{ word: 'office_part_unreadable' }],
    });
  });
});

function findLocal(bytes: Uint8Array, name: string): number {
  const needle = Buffer.from(name, 'latin1');
  const whole = Buffer.from(bytes);
  for (let at = whole.indexOf(needle); at !== -1; at = whole.indexOf(needle, at + 1)) {
    if (whole.readUInt32LE(at - 30) === 0x04034b50) return at - 30;
  }
  throw new Error('no local header');
}

describe('part names stay inside the archive', () => {
  it.each([
    '../evil.xml',
    'word/../../evil.xml',
    '/etc/evil.xml',
    '\\evil.xml',
    'C:evil.xml',
    'word\\..\\..\\evil.xml',
  ])('%s is the wrong type', (name) => {
    const bytes = zip(wordParts([{ name, body: '<x/>' }]));
    expect(inspectUpload(bytes, { accept: ['docx'] })).toEqual({
      ok: false,
      family: 'wrong_type',
      code: 'office_part_name',
    });
  });

  it('ordinary names with dots pass', () => {
    const bytes = zip(
      wordParts([
        { name: 'word/_rels/document.xml.rels', body: '<r/>' },
        { name: 'customXml/item1..xml', body: '<c/>' },
      ]),
    );
    expect(inspectUpload(bytes, { accept: ['docx'] })).toMatchObject({ ok: true });
  });
});

describe('the directory checked is the one the parsers read', () => {
  it('a second end record after the one that ends the file is the wrong type', () => {
    const bytes = zip(wordParts(), {
      comment: concat(ascii('note '), [0x50, 0x4b, 0x05, 0x06], new Uint8Array(18)),
    });
    expect(inspectUpload(bytes, { accept: ['docx'] })).toEqual({
      ok: false,
      family: 'wrong_type',
      code: 'office_directory',
    });
  });

  it('a directory that does not end where the end record starts is the wrong type', () => {
    const bytes = zip(wordParts(), { gapBeforeEnd: 76 });
    expect(inspectUpload(bytes, { accept: ['docx'] })).toMatchObject({ code: 'office_directory' });
  });

  it('a central record after the stated number is the wrong type', () => {
    const bytes = zip(wordParts(), { countLess: 1 });
    expect(inspectUpload(bytes, { accept: ['docx'] })).toMatchObject({ code: 'office_directory' });
  });

  it('a ZIP64 size the parsers would read as another number is the wrong type', () => {
    const bytes = zip(
      wordParts([{ name: 'word/x.xml', body: '<x/>', zip64: { uncompressed: [5, 1] } }]),
    );
    expect(inspectUpload(bytes, { accept: ['docx'] })).toMatchObject({ code: 'office_directory' });
  });

  it('a ZIP64 extra field stating a large part is held to the ceilings', () => {
    const bytes = zip(
      wordParts([
        {
          name: 'word/x.xml',
          body: 'x',
          zip64: { uncompressed: [MAX_OFFICE_PART_EXPANDED_BYTES + 1, 0] },
        },
      ]),
    );
    expect(inspectUpload(bytes, { accept: ['docx'] })).toMatchObject({ code: 'office_too_large' });
  });
});

describe('the cheap paths stay cheap', () => {
  it('naming a held file reads the directory only, and still names a refused one', () => {
    const liar = zip(
      excelParts([
        { name: 'xl/worksheets/sheet9.xml', body: { run: 64 * 1024 * 1024 }, statedSize: 1024 },
      ]),
    );
    expect(sniffUploadKind(liar)).toBe('xlsx');
    expect(sniffUploadKind(zip(wordParts([{ name: '../x.xml', body: 'x' }])))).toBe('docx');
  });
});

describe('the inflate stays inside the scan budgets', () => {
  it('parts that fill the whole ceiling are read inside the time and work budgets', () => {
    // Room left for the other parts of the workbook.
    const third = Math.floor(MAX_OFFICE_EXPANDED_BYTES / 3) - 64 * 1024;
    const parts = [1, 2, 3].map((i) => ({
      name: `xl/worksheets/big${i}.xml`,
      body: { run: third },
    }));
    const bytes = zip(excelParts(parts));
    const started = performance.now();
    expect(verdict(bytes, 'xlsx').result).toEqual({ ok: true });
    expect(performance.now() - started).toBeLessThan(SCAN_TIME_BUDGET_MS);
  });

  it('the inflate counts against the work budget', () => {
    const bytes = zip(
      excelParts([{ name: 'xl/worksheets/sheet2.xml', body: { run: 4 * 1024 * 1024 } }]),
    );
    expect(inspectOfficeParts(bytes, 'xlsx', { workBudgetBytes: 1024 * 1024 })).toEqual({
      ok: false,
      family: 'could_not_check',
      code: 'scan_budget',
    });
  });
});
