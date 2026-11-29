import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

// ---------------------------------------------------------------------------
// Security invariant (part 6, stage 6a): the PO import file (CSV or PDF, read
// at parse) and the PO scan frames go through the one upload check. A refusal
// is one malware / blocked event in the organization, with no file name; a
// refused import file is removed from storage and the import fails with the
// check's sentence; a clean file reaches the parser byte for byte as before.
// Tiny made-up files only.
// ---------------------------------------------------------------------------

const { mockAudit, mockParsePoFile, mockExtract, mockAdmin, adminRemove, mockUpload } = vi.hoisted(
  () => ({
    mockAudit: vi.fn(async (_event: unknown, _ctx?: unknown) => {}),
    mockParsePoFile: vi.fn(),
    mockExtract: vi.fn(),
    mockAdmin: vi.fn(),
    adminRemove: vi.fn(async (paths: string[]) => ({ data: paths.map((name) => ({ name })), error: null })),
    mockUpload: vi.fn(async () => ({ data: { path: 'p' }, error: null })),
  }),
);
/** What the service client's "does another import name this file?" look answers. */
let othersNamingTheFile: { data: unknown; error: { message: string } | null } = { data: [], error: null };
vi.mock('./audit', () => ({ audit: mockAudit }));
vi.mock('@/lib/po-parser', () => ({ parsePoFile: mockParsePoFile }));
vi.mock('@/lib/po-scan/extract', () => ({ extractPoFromMedia: mockExtract, SCAN_MODEL_NAME: 'mock' }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: mockAdmin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { recordSecurityEvent } from '@/server/security/events';
import { UPLOAD_EMPTY_MESSAGE, UPLOAD_REFUSED_MESSAGE } from '@/server/security/upload-checks';

import { POST as scanRoute } from '@/app/api/po-imports/scan/route';

import { PoImportsService } from './po-imports';

const record = vi.mocked(recordSecurityEvent);
const ORG = '11111111-1111-4111-8111-111111111111';
const IMPORT_ID = 'imp-checks-1';
const PATH = `${ORG}/po-imports/33333333-3333-4333-8333-333333333333`;

const enc = (s: string) => Buffer.from(s, 'latin1');

beforeEach(() => {
  vi.clearAllMocks();
  othersNamingTheFile = { data: [], error: null };
  mockAdmin.mockImplementation(() => ({
    storage: { from: () => ({ remove: adminRemove, upload: mockUpload }) },
    from: makeSupabaseStub({ 'po_imports.select': () => othersNamingTheFile }).client.from,
  }));
  mockParsePoFile.mockResolvedValue({ lines: [], rawText: '' });
});

function parseStub(sourceType: 'pdf' | 'csv' | 'scan' | 'xlsx', body: Buffer, status = 'uploaded') {
  const stub = makeSupabaseStub({
    'po_imports.select': {
      data: {
        id: IMPORT_ID,
        status,
        source_type: sourceType,
        storage_path: `${PATH}.${sourceType}`,
        vendor_id: null,
      },
      error: null,
    },
    'po_imports.update': { data: { id: IMPORT_ID }, error: null },
  });
  const download = vi.fn(async () => ({
    data: { arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) },
    error: null,
  }));
  stub.client.storage.from = vi.fn(() => ({ download })) as never;
  return stub;
}

function failedWith(stub: ReturnType<typeof parseStub>): unknown {
  const updates = stub.chainArgsAll.get('po_imports.update') ?? [];
  return updates
    .map((args) => args[0]?.[0] as Record<string, unknown> | undefined)
    .find((u) => u?.status === 'failed')?.parse_error;
}

const svcFor = (stub: { client: unknown }) =>
  new PoImportsService(makeServiceContext(stub.client as never, { organizationId: ORG }) as never);

describe('PO import file at parse', () => {
  it('a clean CSV reaches the parser byte for byte, records nothing, removes nothing', async () => {
    const csv = enc('Item,Qty\r\nCafé,2\r\n'); // a single-byte code page letter is still text
    const stub = parseStub('csv', csv);
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).toHaveBeenCalledTimes(1);
    expect(Buffer.compare(mockParsePoFile.mock.calls[0]![0] as Buffer, csv)).toBe(0);
    expect(record).not.toHaveBeenCalled();
    expect(adminRemove).not.toHaveBeenCalled();
  });

  it('a clean PDF with a little leading junk still parses (the first-kilobyte rule is kept)', async () => {
    const pdf = enc('\r\n%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF\n');
    const stub = parseStub('pdf', pdf);
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a binary file called .csv',
      'csv' as const,
      Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]),
      'upload_wrong_type',
      'This file is not a CSV text file. Save it as CSV and upload it again.',
    ],
    ['a file that is not a PDF', 'pdf' as const, enc('just words'), 'upload_wrong_type', 'This file is not a PDF.'],
    [
      'a PDF with a script name in it',
      'pdf' as const,
      enc('%PDF-1.7\n1 0 obj\n<< /S /JavaScript >>\nendobj\n%%EOF\n'),
      'upload_active_content',
      UPLOAD_REFUSED_MESSAGE,
    ],
  ])('%s: refused before the parser, removed, one event, the sentence stored', async (_what, type, body, reason, sentence) => {
    const stub = parseStub(type, body);
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).not.toHaveBeenCalled();
    expect(failedWith(stub)).toBe(sentence);
    expect(adminRemove).toHaveBeenCalledWith([`${PATH}.${type}`]);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toEqual({
      category: 'malware',
      outcome: 'blocked',
      reason,
      source: 'web',
      organizationId: ORG,
    });
    expect(JSON.stringify(record.mock.calls[0])).not.toContain('po-imports');
  });

  it('NEW: a refused file another import also names is kept (refused, recorded once, not removed)', async () => {
    othersNamingTheFile = { data: [{ id: 'imp-cancelled-earlier' }], error: null };
    const stub = parseStub('csv', Buffer.from([0x00, 0x01, 0x02]));
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).not.toHaveBeenCalled();
    expect(failedWith(stub)).toBe('This file is not a CSV text file. Save it as CSV and upload it again.');
    expect(adminRemove).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('NEW: when that look fails, the refused file is kept and the refusal stands', async () => {
    othersNamingTheFile = { data: null, error: { message: 'down' } };
    const stub = parseStub('pdf', enc('just words'));
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).not.toHaveBeenCalled();
    expect(failedWith(stub)).toBe('This file is not a PDF.');
    expect(adminRemove).not.toHaveBeenCalled();
  });

  it.each([
    ['a photo', Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0, 5, 0, 4, 0x01, 0x00, 0xff, 0xd9])],
    ['a PDF', enc('%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF\n')],
  ])('Re-parse on a scan import: %s reaches the parser as before, nothing recorded or removed', async (_what, body) => {
    const stub = parseStub('scan', body);
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).toHaveBeenCalledTimes(1);
    expect(Buffer.compare(mockParsePoFile.mock.calls[0]![0] as Buffer, body)).toBe(0);
    expect(record).not.toHaveBeenCalled();
    expect(adminRemove).not.toHaveBeenCalled();
  });

  it('Re-parse on a scan import whose file is a web page: refused and recorded', async () => {
    const stub = parseStub('scan', enc('<!DOCTYPE html><p>x</p>'));
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).not.toHaveBeenCalled();
    expect(failedWith(stub)).toBe('This file is not a picture or PDF we can read as a purchase order.');
    expect(record.mock.calls[0]![0]).toMatchObject({ reason: 'upload_wrong_type' });
  });

  it('S8: the import is failed, with the sentence, BEFORE the file is held or removed, and written once', async () => {
    const stub = parseStub('pdf', enc('just words'));
    let failedWhenRemoved: unknown = 'not removed';
    adminRemove.mockImplementationOnce(async (paths: string[]) => {
      failedWhenRemoved = failedWith(stub);
      return { data: paths.map((name) => ({ name })), error: null };
    });
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(failedWhenRemoved).toBe('This file is not a PDF.');
    const failedUpdates = (stub.chainArgsAll.get('po_imports.update') ?? []).filter(
      (args) => (args[0]?.[0] as Record<string, unknown> | undefined)?.status === 'failed',
    );
    expect(failedUpdates).toHaveLength(1);
    expect(mockAudit.mock.calls.filter(([e]) => (e as { event: string }).event === 'po_import.failed')).toHaveLength(1);
  });

  it('S8: a hold or removal that never ends leaves the import failed, never parsing', async () => {
    const stub = parseStub('csv', Buffer.from([0x00, 0x01, 0x02]));
    adminRemove.mockImplementationOnce(() => new Promise(() => undefined));
    void svcFor(stub).parseImport(IMPORT_ID);
    await vi.waitFor(() => expect(adminRemove).toHaveBeenCalled());
    expect(failedWith(stub)).toBe('This file is not a CSV text file. Save it as CSV and upload it again.');
  });

  it('a removal leaves one audit line, with no path', async () => {
    const stub = parseStub('pdf', enc('just words'));
    await svcFor(stub).parseImport(IMPORT_ID);
    const lines = mockAudit.mock.calls.filter(
      ([e]) => (e as { event: string }).event === 'security.upload_refused_removed',
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]![0]).toEqual({
      event: 'security.upload_refused_removed',
      entityType: 'upload',
      entityId: null,
      extra: { surface: 'po_import_file', why: 'wrong_type', objects: 1 },
    });
    expect(JSON.stringify(lines[0])).not.toContain('po-imports');
  });

  it.each(['parsed', 'needs_review', 'failed'])(
    'Re-parse of an import already %s: a refused file is refused and recorded, never removed',
    async (status) => {
      const stub = parseStub('pdf', enc('just words'), status);
      await svcFor(stub).parseImport(IMPORT_ID);
      expect(mockParsePoFile).not.toHaveBeenCalled();
      expect(failedWith(stub)).toBe('This file is not a PDF.');
      expect(record).toHaveBeenCalledTimes(1);
      expect(adminRemove).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a scan import', 'scan' as const, enc('<!DOCTYPE html><p>x</p>')],
    ['an older spreadsheet import', 'xlsx' as const, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])],
  ])('%s refused at its first parse is kept (only a CSV or PDF upload is removed)', async (_what, type, body) => {
    const stub = parseStub(type, body);
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
    expect(adminRemove).not.toHaveBeenCalled();
  });

  it.each(['csv', 'pdf'] as const)(
    'an empty %s file is not a refused file: the empty sentence stored, removed as empty, nothing recorded (lab walk 6, W6-F1)',
    async (type) => {
      const stub = parseStub(type, Buffer.alloc(0));
      await svcFor(stub).parseImport(IMPORT_ID);
      expect(mockParsePoFile).not.toHaveBeenCalled();
      expect(failedWith(stub)).toBe(UPLOAD_EMPTY_MESSAGE);
      expect(adminRemove).toHaveBeenCalledWith([`${PATH}.${type}`]);
      const lines = mockAudit.mock.calls.filter(
        ([e]) => (e as { event: string }).event === 'security.upload_refused_removed',
      );
      expect(lines.map(([e]) => (e as { extra: unknown }).extra)).toEqual([
        { surface: 'po_import_file', why: 'empty', objects: 1 },
      ]);
      expect(record).not.toHaveBeenCalled();
    },
  );

  it('a recorder that fails: still refused, still removed', async () => {
    record.mockImplementationOnce(async () => {
      throw new Error('recorder down');
    });
    const stub = parseStub('csv', Buffer.from([0x00, 0x01, 0x02]));
    await svcFor(stub).parseImport(IMPORT_ID);
    expect(mockParsePoFile).not.toHaveBeenCalled();
    expect(adminRemove).toHaveBeenCalledTimes(1);
  });
});

describe('PO scan frames', () => {
  function scanSvc() {
    const stub = makeSupabaseStub({
      'po_imports.select': { data: [], error: null },
      'po_imports.insert': { data: { id: IMPORT_ID }, error: null },
      'po_imports.update': { data: [], error: null },
    });
    return svcFor(stub);
  }

  it('a refused frame: one event, nothing stored, nothing sent to the model', async () => {
    await expect(
      scanSvc().createFromScan({
        files: [{ bytes: enc('<html>not a scan</html>'), mimeType: 'image/jpeg', fileName: 'secret-name.jpg' }],
      }),
    ).rejects.toMatchObject({ code: 'validation_error' });
    expect(mockExtract).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({ reason: 'upload_wrong_type', organizationId: ORG });
    expect(JSON.stringify(record.mock.calls[0])).not.toContain('secret-name');
  });

  it('a PDF frame with active content: active content, once', async () => {
    await expect(
      scanSvc().createFromScan({
        files: [
          {
            bytes: enc('%PDF-1.7\n1 0 obj\n<< /S /Launch >>\nendobj\n%%EOF\n'),
            mimeType: 'application/pdf',
            fileName: 'x.pdf',
          },
        ],
      }),
    ).rejects.toMatchObject({ message: UPLOAD_REFUSED_MESSAGE });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0]).toMatchObject({ reason: 'upload_active_content' });
  });
});

describe('PO scan frames: an empty file (lab walk 6, W6-F1)', () => {
  const EMPTY = new Uint8Array(0);

  function scanStub() {
    return makeSupabaseStub({
      'po_imports.select': { data: [], error: null },
      'po_imports.insert': { data: { id: IMPORT_ID }, error: null },
      'po_imports.update': { data: [], error: null },
    });
  }

  it('the service: the empty sentence, nothing stored, nothing sent to the model, nothing recorded', async () => {
    await expect(
      svcFor(scanStub()).createFromScan({
        files: [{ bytes: EMPTY, mimeType: 'image/png', fileName: 'secret-name.png' }],
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: UPLOAD_EMPTY_MESSAGE });
    expect(mockExtract).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  describe('the route, a multipart body', () => {
    beforeEach(() => {
      vi.mocked(withApiContext).mockResolvedValue(
        makeServiceContext(scanStub().client as never, { organizationId: ORG }) as never,
      );
      vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 60_000 } as never);
    });

    function post(files: Array<{ name: string; type: string }>, mode?: string) {
      const form = new FormData();
      for (const f of files) form.append('file', new File([EMPTY], f.name, { type: f.type }));
      if (mode) form.append('mode', mode);
      return scanRoute(new Request('https://test.local/api/po-imports/scan', { method: 'POST', body: form }));
    }

    it.each([
      ['a picture', [{ name: 'secret-name.png', type: 'image/png' }], undefined],
      ['a PDF', [{ name: 'secret-name.pdf', type: 'application/pdf' }], undefined],
      [
        'two files, each its own purchase order',
        [
          { name: 'secret-name-1.jpg', type: 'image/jpeg' },
          { name: 'secret-name-2.pdf', type: 'application/pdf' },
        ],
        'separate',
      ],
    ])('%s: 400 with the empty sentence, nothing stored or sent, nothing recorded', async (_what, files, mode) => {
      const res = await post(files, mode);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'validation_error', message: UPLOAD_EMPTY_MESSAGE });
      expect(mockExtract).not.toHaveBeenCalled();
      expect(mockUpload).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    });
  });
});
