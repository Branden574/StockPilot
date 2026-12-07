import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Part 6, stage 6d: what the checks note and do not refuse is counted, and
// reported at most once an hour per word and kind per instance (an info
// report, tag upload-checks.note): a fixed word, the kind, the path's
// surface, a count and the largest length. Never a byte, a name or a path; never on a refused file or
// a file no person sent; never a change to any answer. Fixtures are tiny
// made-up files built here (the repository is public).
// ---------------------------------------------------------------------------

const { fetchObjectWindowMock, fetchObjectWholeMock, reportMock } = vi.hoisted(() => ({
  fetchObjectWindowMock: vi.fn(),
  fetchObjectWholeMock: vi.fn(),
  reportMock: vi.fn(async () => undefined),
}));
vi.mock('@/lib/storage-object-prefix', () => ({
  fetchObjectPrefix: vi.fn(),
  fetchObjectWindow: fetchObjectWindowMock,
  fetchObjectWhole: fetchObjectWholeMock,
  SNIFF_PREFIX_BYTES: 4096,
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: reportMock }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    throw new Error('outside a request');
  }),
}));

import { recordSecurityEvent } from '@/server/security/events';

import {
  checkStoredUpload,
  checkUploadBytes,
  resetUploadNotesForTests,
  type StoredUploadBucket,
} from './upload-checks';

const record = vi.mocked(recordSecurityEvent);
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const NAME = 'delivery-photo-of-a-secret-vendor.jpg';
const PATH = `${ORG}/22222222-2222-4222-8222-222222222222/${NAME}`;

const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const concat = (...parts: Array<Uint8Array | number[]>) => {
  const arrays = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of arrays) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** A JPEG (SOI, a frame of 3 by 2, EOI) and, for a motion photo, the video a phone appends. */
const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x03, 0x01, 0x01, 0x11, 0x00, 0xff,
  0xd9,
]);
const VIDEO = concat(
  [0, 0, 0, 0x18],
  ascii('ftypmp42'),
  [0, 0, 0, 0],
  ascii('isommp42'),
  new Array(40).fill(7),
);
const MOTION_PHOTO = concat(JPEG, VIDEO);
const LONGER_MOTION_PHOTO = concat(JPEG, VIDEO, new Array(100).fill(9));
const PDF_FORM_WITH_SCRIPT = Uint8Array.from(
  ascii('%PDF-1.7\n1 0 obj\n<< /AcroForm << /XFA 2 0 R >> /S /JavaScript >>\nendobj\n%%EOF\n'),
);
/** A PDF with a stream its own dictionary says is LZW, holding bytes no reading decodes. */
const PDF_WITH_UNREADABLE_STREAM = concat(
  ascii(
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n3 0 obj\n<< /Filter /LZWDecode >>\nstream\n',
  ),
  [0xff, 0xff],
  new Array(62).fill(0xfe),
  ascii('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'),
);

const base = {
  surface: 'maintenance_photo' as const,
  organizationId: ORG,
  accept: ['jpeg', 'pdf'] as const,
};

let now = 1_800_000_000_000;
beforeEach(() => {
  vi.clearAllMocks();
  record.mockImplementation(async () => undefined);
  resetUploadNotesForTests();
  now = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

function onlyReport() {
  expect(reportMock).toHaveBeenCalledTimes(1);
  const [error, context] = reportMock.mock.calls[0]! as unknown as [
    Error,
    { tag: string; level: string; extra: Record<string, unknown> },
  ];
  expect(context.tag).toBe('upload-checks.note');
  expect(context.level).toBe('info');
  expect(Object.keys(context.extra).sort()).toEqual([
    'count',
    'kind',
    'largest_bytes',
    'note',
    'surface',
  ]);
  const said = JSON.stringify([error.message, context]);
  expect(said).not.toContain(NAME);
  expect(said).not.toContain(ORG);
  return context.extra;
}

describe('notes on an accepted file', () => {
  it('a motion photo is accepted as before, records no event, and its trailer is reported once', async () => {
    expect(await checkUploadBytes(MOTION_PHOTO, base)).toMatchObject({ ok: true, kind: 'jpeg' });
    expect(record).not.toHaveBeenCalled();
    expect(onlyReport()).toEqual({
      note: 'image_trailer',
      kind: 'jpeg',
      surface: 'maintenance_photo',
      count: 1,
      largest_bytes: VIDEO.length,
    });
  });

  it('within the hour the word is counted, not reported; after it, the count and the largest length go out', async () => {
    await checkUploadBytes(MOTION_PHOTO, base);
    reportMock.mockClear();
    await checkUploadBytes(LONGER_MOTION_PHOTO, base);
    await checkUploadBytes(MOTION_PHOTO, base);
    expect(reportMock).not.toHaveBeenCalled();
    now += 60 * 60_000;
    await checkUploadBytes(MOTION_PHOTO, base);
    expect(onlyReport()).toMatchObject({
      note: 'image_trailer',
      count: 3,
      largest_bytes: VIDEO.length + 100,
    });
  });

  it('a stored object that passes is noted the same way', async () => {
    fetchObjectWindowMock.mockResolvedValue({
      prefix: MOTION_PHOTO,
      totalSize: MOTION_PHOTO.byteLength,
    });
    const store = { remove: vi.fn(), createSignedUrl: vi.fn() } as unknown as StoredUploadBucket;
    const out = await checkStoredUpload(store, PATH, {
      ...base,
      maxBytes: 15 * 1024 * 1024,
      removeOnRefusal: [PATH],
      stillNamed: vi.fn(async () => false),
      removedBy: { organizationId: ORG, userId: USER },
      unreadableMessage: 'This file could not be verified.',
    });
    expect(out).toMatchObject({ ok: true, kind: 'jpeg' });
    expect(onlyReport()).toMatchObject({ note: 'image_trailer', count: 1 });
  });

  it('a report that fails changes no answer', async () => {
    reportMock.mockImplementationOnce(async () => {
      throw new Error('webhook down');
    });
    expect(await checkUploadBytes(MOTION_PHOTO, base)).toMatchObject({ ok: true });
  });
});

describe('a PDF accepted that the checks could not fully read (stage 6d)', () => {
  const stored = {
    ...base,
    maxBytes: 15 * 1024 * 1024,
    removeOnRefusal: [PATH],
    stillNamed: vi.fn(async () => false),
    removedBy: { organizationId: ORG, userId: USER },
    unreadableMessage: 'This file could not be verified.',
  };

  it('is accepted, and is one event for the console: malware, allowed, with the organization and nothing of the file', async () => {
    expect(await checkUploadBytes(PDF_WITH_UNREADABLE_STREAM, base)).toMatchObject({
      ok: true,
      kind: 'pdf',
    });
    expect(record).toHaveBeenCalledTimes(1);
    const [event] = record.mock.calls[0]!;
    expect(event).toEqual({
      category: 'malware',
      outcome: 'allowed',
      reason: 'upload_not_fully_checked',
      source: 'web',
      organizationId: ORG,
    });
    expect(JSON.stringify(record.mock.calls[0])).not.toContain(NAME);
    // The note's report carries the path's surface, which the record has no column for.
    expect(onlyReport()).toMatchObject({
      note: 'pdf_unreadable_stream',
      kind: 'pdf',
      surface: 'maintenance_photo',
    });
  });

  it('from the phone, and through a stored object the same way', async () => {
    const headers = new Headers({ authorization: 'Bearer abc.def' });
    await checkUploadBytes(PDF_WITH_UNREADABLE_STREAM, { ...base, headers });
    expect(record.mock.calls[0]![0]).toMatchObject({ outcome: 'allowed', source: 'phone' });
    record.mockClear();
    fetchObjectWindowMock.mockResolvedValue({
      prefix: PDF_WITH_UNREADABLE_STREAM,
      totalSize: PDF_WITH_UNREADABLE_STREAM.byteLength,
    });
    const store = { remove: vi.fn(), createSignedUrl: vi.fn() } as unknown as StoredUploadBucket;
    expect(await checkStoredUpload(store, PATH, stored)).toMatchObject({ ok: true, kind: 'pdf' });
    expect(record.mock.calls.map(([e]) => e.reason)).toEqual(['upload_not_fully_checked']);
    expect(store.remove).not.toHaveBeenCalled();
  });

  it('a recorder that fails changes no answer; a file no person sent records nothing', async () => {
    record.mockRejectedValueOnce(new Error('recorder down'));
    expect(await checkUploadBytes(PDF_WITH_UNREADABLE_STREAM, base)).toMatchObject({ ok: true });
    record.mockClear();
    await checkUploadBytes(PDF_WITH_UNREADABLE_STREAM, {
      ...base,
      notRecorded: 'server_fetched_cover',
    });
    expect(record).not.toHaveBeenCalled();
  });

  it('a PDF read in full records nothing', async () => {
    await checkUploadBytes(
      Uint8Array.from(ascii('%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF\n')),
      base,
    );
    expect(record).not.toHaveBeenCalled();
  });
});

describe('no notes where nothing is to be recorded', () => {
  it('a refused file records its one event and reports no note', async () => {
    expect(await checkUploadBytes(PDF_FORM_WITH_SCRIPT, base)).toMatchObject({
      ok: false,
      family: 'active_content',
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(reportMock).not.toHaveBeenCalled();
  });

  it('a file no person sent reports nothing', async () => {
    await checkUploadBytes(MOTION_PHOTO, { ...base, notRecorded: 'server_fetched_cover' });
    expect(reportMock).not.toHaveBeenCalled();
  });

  it('a file with nothing to note reports nothing', async () => {
    await checkUploadBytes(JPEG, base);
    expect(reportMock).not.toHaveBeenCalled();
  });
});
