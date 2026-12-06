import { createHash, randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Security invariant (part 6, stage 6b): HELD, NOT DELETED. The stored file
// the upload check JUDGED and refused with one of its four verdicts is held
// for the console, in this order (the review's fix round): its whole bytes
// read (under the read's own shorter deadline when not already in hand); the
// original and any companion deleted as 6a deletes them (once more when the
// judged file is not listed gone); the hold recorded only once the original
// is gone; then the held copy written with upsert false. A companion is never
// held. The hold never costs the delete: a read that does not finish in time
// means no hold, and the person's sentence is today's. Every other answer (a
// cap, another file at a held place, a refusal word, an error, no answer in
// time, a surface that is not held, a removal that is not a verdict, no slot)
// removes the objects exactly as 6a did, and the organization's audit line is
// 6a's. Nothing of the file's name, the uploader's path (outside its strict
// form) or its content is ever sent to the database or a report. Tiny
// made-up files only.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  fetchObjectPrefix: vi.fn(),
  fetchObjectWindow: vi.fn(),
  fetchObjectWhole: vi.fn(),
  db: vi.fn(),
  admin: null as unknown,
  adminThrows: false,
  report: vi.fn(async (..._a: unknown[]) => undefined),
}));
vi.mock('@/lib/storage-object-prefix', () => ({
  fetchObjectPrefix: h.fetchObjectPrefix,
  fetchObjectWindow: h.fetchObjectWindow,
  fetchObjectWhole: h.fetchObjectWhole,
  SNIFF_PREFIX_BYTES: 4096,
  STORAGE_WHOLE_READ_LIMIT_MS: 20_000,
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    if (h.adminThrows) throw new Error('no service key in this environment');
    return h.admin;
  },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    throw new Error('outside a request');
  }),
}));

import {
  STORAGE_STEP_LIMIT_MS,
  UPLOAD_CHECK_BUDGET_MS,
  withStorageDeadline,
} from '@/lib/storage-steps';
import { audit } from '@/server/services/audit';
import { BucketDouble, rpcAnswer, StorageDouble } from '@/test/storage-double';

import {
  checkStoredUpload,
  HOLD_ANSWER_MARGIN_MS,
  HOLD_CAP_MEMO_MS,
  HOLD_MIN_TIME_LEFT_MS,
  HOLD_READ_LIMIT_MS,
  HOLD_READS_AT_ONCE,
  HOLD_RESERVE_MS,
  holdOrRemoveRefused,
  resetHeldMemoryForTests,
  type HeldBytesInHand,
  type StoredUploadBucket,
  type StoredUploadInput,
  type UploadRemovedBy,
} from './upload-checks';

const auditMock = vi.mocked(audit);
const HELD = 'held-uploads';
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const PO_ID = '22222222-2222-4222-8222-222222222222';
const FILE_ID = '44444444-4444-4444-8444-444444444444';
const ITEM = '55555555-5555-4555-8555-555555555555';
const PHOTO = '66666666-6666-4666-8666-666666666666';
const NAME = 'quarterly-secret-vendor-invoice.pdf';
/** A PO attachment at its strict form (kept), and one whose name an uploader typed (never kept). */
const STRICT = `${ORG}/${PO_ID}/${FILE_ID}.pdf`;
const TYPED = `${ORG}/${PO_ID}/${NAME}`;
const PHOTO_KEY = `${ORG}/items/${ITEM}/${PHOTO}.png`;
const THUMB_KEY = `${ORG}/items/${ITEM}/${PHOTO}-thumb.webp`;
const BY: UploadRemovedBy = { organizationId: ORG, userId: USER };

const ascii = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
/** A tiny PDF that asks to run something when opened (a marker only; nothing runs). */
const PDF_SCRIPT = ascii('%PDF-1.7\n1 0 obj\n<< /S /JavaScript >>\nendobj\n%%EOF\n');
const HTML = ascii('<!DOCTYPE html><p>not a picture</p>');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** The judged file with its whole bytes in hand, or (bytes null) one the hold must read. */
const inHand = (path: string, bytes: Uint8Array): HeldBytesInHand => ({
  path,
  size: bytes.byteLength,
  bytes,
});
const toRead = (path: string, size: number): HeldBytesInHand => ({ path, size, bytes: null });

let storage: StorageDouble;
let po: BucketDouble;
let images: BucketDouble;
let held: BucketDouble;

/** The database's answer to held_upload_record: held, a new row, unless a test says otherwise. */
function heldAnswer(over: Record<string, unknown> = {}) {
  return {
    data: {
      held: true,
      already_held: false,
      refused: null,
      id: over.held_key ?? randomUUID(),
      held_key: randomUUID(),
      held_bucket: HELD,
      original_bucket: 'po-attachments',
      releasable: true,
      held_at: '2026-11-28T12:00:00.000Z',
      ...over,
    },
    error: null,
  };
}
const refusedAnswer = (word: string) => ({
  data: {
    held: false,
    already_held: false,
    refused: word,
    id: null,
    held_key: null,
    held_bucket: null,
  },
  error: null,
});

function recordCalls(): Array<Record<string, unknown>> {
  return h.db.mock.calls
    .filter((c) => c[0] === 'held_upload_record')
    .map((c) => c[1] as Record<string, unknown>);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHeldMemoryForTests();
  h.adminThrows = false;
  storage = new StorageDouble();
  po = storage.bucket('po-attachments');
  images = storage.bucket('item-images');
  held = storage.bucket(HELD);
  h.admin = { rpc: (name: string, args?: unknown) => rpcAnswer(() => h.db(name, args)), storage };
  h.db.mockImplementation(async () => heldAnswer());
  h.fetchObjectWhole.mockImplementation(async (store: BucketDouble, key: string, size: number) => {
    const o = store.objects.get(key);
    return o && o.bytes.byteLength === size ? o.bytes : null;
  });
  h.fetchObjectWindow.mockImplementation(async (store: BucketDouble, key: string) => {
    const o = store.objects.get(key);
    return o ? { prefix: o.bytes.subarray(0, 4096), totalSize: o.bytes.byteLength } : null;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/** The one audit line of what was done, and nothing of the file in it. */
function onlyAuditLine() {
  expect(auditMock).toHaveBeenCalledTimes(1);
  const [payload] = auditMock.mock.calls[0]!;
  const text = JSON.stringify(payload);
  expect(text).not.toContain(NAME);
  expect(text).not.toContain(PO_ID);
  return payload as { event: string; extra: Record<string, unknown> };
}

/** An item photo's finalize input: the photo and its thumbnail are removed together on a refusal. */
const photoInput = (over: Partial<StoredUploadInput> = {}): StoredUploadInput => ({
  surface: 'item_photo',
  organizationId: ORG,
  accept: ['png', 'jpeg', 'webp'],
  maxBytes: 10 * 1024 * 1024,
  removeOnRefusal: [PHOTO_KEY, THUMB_KEY],
  stillNamed: async () => false,
  removedBy: BY,
  unreadableMessage: 'This photo could not be read.',
  ...over,
});

/** A web page longer than the check's first window, so the hold has to read it whole. */
function pageLongerThanTheWindow(): Uint8Array {
  const bytes = new Uint8Array(5000).fill(0x20);
  bytes.set(HTML);
  return bytes;
}

describe('the order: read whole, delete as before, record, then write the held copy', () => {
  it('a refused PO attachment is held: deleted first, then one record, then the copy at the row id, octet-stream, upsert false', async () => {
    po.put(STRICT, PDF_SCRIPT);
    const out = await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(out).toEqual({ done: 'removed', objects: 1 });
    expect(po.objects.has(STRICT)).toBe(false);

    const [args] = recordCalls();
    expect(args).toEqual({
      p_organization_id: ORG,
      p_surface: 'po_attachment',
      p_kind: 'pdf',
      p_size_bytes: PDF_SCRIPT.byteLength,
      p_reason: 'upload_active_content',
      p_uploaded_by: USER,
      p_object_ref: sha(`po-attachments/${STRICT}`),
      p_original_key: STRICT,
    });
    const heldKey = (await h.db.mock.results[0]!.value).data.held_key as string;
    expect(held.objects.get(heldKey)?.bytes).toEqual(PDF_SCRIPT);
    expect(held.upload).toHaveBeenCalledWith(heldKey, PDF_SCRIPT, {
      contentType: 'application/octet-stream',
      upsert: false,
    });
    // The removal, then the record, then the held write (S4: never a hold
    // recorded while the original is still where it was uploaded).
    const removeAt = po.remove.mock.invocationCallOrder[0]!;
    const recordAt = h.db.mock.invocationCallOrder[0]!;
    const writeAt = held.upload.mock.invocationCallOrder[0]!;
    expect(removeAt).toBeLessThan(recordAt);
    expect(recordAt).toBeLessThan(writeAt);
    // No link to a held copy, ever.
    expect(held.createSignedUrl).not.toHaveBeenCalled();
    expect(held.getPublicUrl).not.toHaveBeenCalled();

    // The organization's line is 6a's, with nothing about the hold (MF2).
    const line = onlyAuditLine();
    expect(line.event).toBe('security.upload_refused_removed');
    expect(line.extra).toEqual({ surface: 'po_attachment', why: 'active_content', objects: 1 });
    expect(h.report).not.toHaveBeenCalled();
  });

  it('a key an uploader named is never sent: no original key, and the object is named only by its hash', async () => {
    po.put(TYPED, PDF_SCRIPT);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [TYPED],
      'po_attachment',
      'active_content',
      BY,
      toRead(TYPED, PDF_SCRIPT.byteLength),
    );
    const [args] = recordCalls();
    expect(args!.p_original_key).toBeNull();
    expect(args!.p_object_ref).toBe(sha(`po-attachments/${TYPED}`));
    expect(JSON.stringify(h.db.mock.calls)).not.toContain(NAME);
    expect(JSON.stringify(h.db.mock.calls)).not.toContain(PO_ID);
    // Read whole from storage first, by the size the check already has.
    expect(po.info).not.toHaveBeenCalled();
    expect(h.fetchObjectWhole).toHaveBeenCalledWith(po, TYPED, PDF_SCRIPT.byteLength);
    expect(h.fetchObjectWhole.mock.invocationCallOrder[0]!).toBeLessThan(
      po.remove.mock.invocationCallOrder[0]!,
    );
    expect(held.objects.size).toBe(1);
  });

  it('through the finalize check: only the judged photo is held; its thumbnail, never judged, is deleted as before (Q4)', async () => {
    const thumb = ascii('<html>also not a picture</html>');
    images.put(PHOTO_KEY, HTML);
    images.put(THUMB_KEY, thumb);
    const out = await checkStoredUpload(
      images as unknown as StoredUploadBucket,
      PHOTO_KEY,
      photoInput(),
    );
    expect(out).toMatchObject({ ok: false, family: 'wrong_type' });
    const calls = recordCalls();
    expect(calls.map((c) => [c.p_surface, c.p_original_key, c.p_reason])).toEqual([
      ['item_photo', PHOTO_KEY, 'upload_wrong_type'],
    ]);
    expect(calls[0]!.p_object_ref).toBe(sha(`item-images/${PHOTO_KEY}`));
    expect(images.objects.size).toBe(0);
    expect([...held.objects.values()].map((o) => o.bytes)).toEqual([HTML]);
    expect(onlyAuditLine().extra).toEqual({ surface: 'item_photo', why: 'wrong_type', objects: 2 });
  });

  it('a record still naming the object: kept, nothing read, recorded or held (6a unchanged)', async () => {
    images.put(PHOTO_KEY, HTML);
    await checkStoredUpload(
      images as unknown as StoredUploadBucket,
      PHOTO_KEY,
      photoInput({ accept: ['png'], removeOnRefusal: [PHOTO_KEY], stillNamed: async () => true }),
    );
    expect(h.db).not.toHaveBeenCalled();
    expect(images.objects.has(PHOTO_KEY)).toBe(true);
    expect(held.objects.size).toBe(0);
    expect(onlyAuditLine().event).toBe('security.upload_refused_kept');
  });
});

describe('the hold never costs the delete (MF1)', () => {
  it('the numbers: the reserve is the delete and the record (8 s each), the least write and the answer margin; the read limit is the link and the whole read', async () => {
    expect(HOLD_RESERVE_MS).toBe(2 * STORAGE_STEP_LIMIT_MS + 5_000 + HOLD_ANSWER_MARGIN_MS);
    // delete 8 + record 8 + least write 5 + answer margin 6 (longer than one 5 s audit insert try).
    expect(HOLD_ANSWER_MARGIN_MS).toBe(6_000);
    expect(HOLD_RESERVE_MS).toBe(27_000);
    expect(HOLD_MIN_TIME_LEFT_MS).toBe(HOLD_RESERVE_MS);
    const actual = await vi.importActual<typeof import('@/lib/storage-object-prefix')>(
      '@/lib/storage-object-prefix',
    );
    expect(HOLD_READ_LIMIT_MS).toBe(STORAGE_STEP_LIMIT_MS + actual.STORAGE_WHOLE_READ_LIMIT_MS);
  });

  it('a hold read that hangs: dropped at its own deadline, well inside the check; the photo and its thumbnail are deleted, and the person gets the same sentence as today', async () => {
    vi.useFakeTimers();
    const page = pageLongerThanTheWindow();
    images.put(PHOTO_KEY, page);
    images.put(THUMB_KEY, ascii('<html>a thumbnail</html>'));
    h.fetchObjectWhole.mockImplementation(() => new Promise(() => undefined));
    let settled = false;
    const pending = checkStoredUpload(
      images as unknown as StoredUploadBucket,
      PHOTO_KEY,
      photoInput(),
    ).then((answer) => {
      settled = true;
      return answer;
    });
    // The read has what is left above the reserve: 45 - 27 = 18 s here.
    const readDeadline = UPLOAD_CHECK_BUDGET_MS - HOLD_RESERVE_MS;
    await vi.advanceTimersByTimeAsync(readDeadline - 1_000);
    expect(settled).toBe(false);
    expect(images.objects.size).toBe(2);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(settled).toBe(true);
    const withHold = await pending;
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(1);
    expect(images.objects.size).toBe(0);
    expect(h.db).not.toHaveBeenCalled();
    expect(held.objects.size).toBe(0);
    expect(onlyAuditLine()).toMatchObject({
      event: 'security.upload_refused_removed',
      extra: { surface: 'item_photo', why: 'wrong_type', objects: 2 },
    });

    // Today's answer: the same upload with holds out of the picture entirely.
    vi.useRealTimers();
    vi.clearAllMocks();
    h.adminThrows = true;
    images.put(PHOTO_KEY, page);
    images.put(THUMB_KEY, ascii('<html>a thumbnail</html>'));
    const today = await checkStoredUpload(
      images as unknown as StoredUploadBucket,
      PHOTO_KEY,
      photoInput(),
    );
    expect(withHold).toEqual(today);
    expect(withHold).toMatchObject({ ok: false, family: 'wrong_type' });
    expect(images.objects.size).toBe(0);
  });

  it('no report is awaited before the delete: a report that never answers holds nothing up', async () => {
    h.report.mockImplementation(() => new Promise(() => undefined));
    h.db.mockImplementation(async () => refusedAnswer('not_a_kind'));
    po.put(STRICT, PDF_SCRIPT);
    const out = await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(out).toEqual({ done: 'removed', objects: 1 });
    expect(h.report).toHaveBeenCalledTimes(1);
  });

  it('less than the reserve left of the deadline: removed as before, nothing read or recorded', async () => {
    po.put(STRICT, PDF_SCRIPT);
    const out = await withStorageDeadline(
      HOLD_MIN_TIME_LEFT_MS - 1_000,
      () =>
        holdOrRemoveRefused(
          po as unknown as StoredUploadBucket,
          [STRICT],
          'po_attachment',
          'active_content',
          BY,
          toRead(STRICT, PDF_SCRIPT.byteLength),
        ),
      () => ({ done: 'removal_failed', objects: 0, code: 'spent' }) as const,
    );
    expect(out).toEqual({ done: 'removed', objects: 1 });
    expect(h.db).not.toHaveBeenCalled();
    expect(h.fetchObjectWhole).not.toHaveBeenCalled();
    expect(po.objects.size).toBe(0);
  });
});

describe('the original is deleted before anything is recorded (S4)', () => {
  it('the first delete fails and the second works: held, recorded only after the second', async () => {
    po.put(STRICT, PDF_SCRIPT);
    po.failNext.set('remove', 1);
    const out = await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(out).toEqual({ done: 'removed', objects: 1 });
    expect(po.remove).toHaveBeenCalledTimes(2);
    expect(po.objects.has(STRICT)).toBe(false);
    expect(h.db.mock.invocationCallOrder[0]!).toBeGreaterThan(
      po.remove.mock.invocationCallOrder[1]!,
    );
    expect(held.objects.size).toBe(1);
    expect(onlyAuditLine().event).toBe('security.upload_refused_removed');
  });

  it('both deletes fail: nothing recorded or written, so the console never lists a file that is still live; the line is 6a\'s "could not remove"', async () => {
    po.put(STRICT, PDF_SCRIPT);
    po.failNext.set('remove', 2);
    const out = await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(out).toEqual({ done: 'removal_failed', objects: 1, code: '500' });
    expect(po.remove).toHaveBeenCalledTimes(2);
    expect(po.objects.has(STRICT)).toBe(true);
    expect(h.db).not.toHaveBeenCalled();
    expect(held.upload).not.toHaveBeenCalled();
    expect(onlyAuditLine()).toMatchObject({
      event: 'security.upload_refused_removal_failed',
      extra: { surface: 'po_attachment', why: 'active_content', objects: 1, code: '500' },
    });
  });

  it('a delete that lists only the companion as gone: the judged file is asked once more; still not listed, it is not held', async () => {
    images.put(PHOTO_KEY, HTML);
    images.put(THUMB_KEY, ascii('<html>t</html>'));
    images.remove.mockImplementation(async (keys: string[]) => {
      const gone = keys.filter((k) => k === THUMB_KEY && images.objects.delete(k));
      return {
        data: gone.map((name) => ({ name, id: `id-${name}`, bucket_id: 'item-images' })),
        error: null,
      };
    });
    const out = await holdOrRemoveRefused(
      images as unknown as StoredUploadBucket,
      [PHOTO_KEY, THUMB_KEY],
      'item_photo',
      'wrong_type',
      BY,
      inHand(PHOTO_KEY, HTML),
    );
    expect(out).toEqual({ done: 'removed', objects: 1 });
    expect(images.remove).toHaveBeenCalledTimes(2);
    expect(h.db).not.toHaveBeenCalled();
    expect(held.objects.size).toBe(0);
    // Storage said it removed something but never named the judged file: one report, fixed words and a count only (R2-1).
    expect(h.report).toHaveBeenCalledTimes(1);
    const [error, context] = h.report.mock.calls[0]! as unknown as [
      Error,
      { tag: string; extra: Record<string, string> },
    ];
    expect(context.tag).toBe('upload-checks.held');
    expect(context.extra).toEqual({ surface: 'item_photo', removed: '1' });
    const text = JSON.stringify([error.message, context]);
    expect(text).not.toContain(PHOTO);
    expect(text).not.toContain(ORG);
  });

  it('that report is throttled: a second such refusal on the instance sends none', async () => {
    for (let i = 0; i < 2; i += 1) {
      const photo = `${ORG}/items/${ITEM}/${randomUUID()}.png`;
      images.put(photo, HTML);
      images.remove.mockImplementation(async () => ({
        data: [{ name: 'somewhere/else', id: 'x', bucket_id: 'item-images' }],
        error: null,
      }));
      await holdOrRemoveRefused(
        images as unknown as StoredUploadBucket,
        [photo],
        'item_photo',
        'wrong_type',
        BY,
        inHand(photo, HTML),
      );
    }
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('a delete that names the judged file reports nothing about naming', async () => {
    po.put(STRICT, PDF_SCRIPT);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(h.report).not.toHaveBeenCalled();
  });

  it('no time left for the second try: not tried, nothing recorded', async () => {
    po.put(STRICT, PDF_SCRIPT);
    po.remove.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      return { data: null, error: { statusCode: '500', name: 'StorageApiError' } };
    });
    vi.useFakeTimers();
    const pending = withStorageDeadline(
      HOLD_MIN_TIME_LEFT_MS + 1_000,
      () =>
        holdOrRemoveRefused(
          po as unknown as StoredUploadBucket,
          [STRICT],
          'po_attachment',
          'active_content',
          BY,
          inHand(STRICT, PDF_SCRIPT),
        ),
      () => ({ done: 'removal_failed', objects: 0, code: 'spent' }) as const,
    );
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await pending).toMatchObject({ done: 'removal_failed', objects: 1 });
    expect(po.remove).toHaveBeenCalledTimes(1);
    expect(h.db).not.toHaveBeenCalled();
  });
});

describe('every other answer removes the object exactly as before', () => {
  async function refuse() {
    po.put(STRICT, PDF_SCRIPT);
    return holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
  }
  function removedAsBefore() {
    expect(po.objects.has(STRICT)).toBe(false);
    expect(held.upload).not.toHaveBeenCalled();
    expect(held.objects.size).toBe(0);
    const line = onlyAuditLine();
    expect(line.event).toBe('security.upload_refused_removed');
    expect(line.extra).toEqual({ surface: 'po_attachment', why: 'active_content', objects: 1 });
  }

  it.each(['uploader_cap', 'organization_cap', 'global_cap', 'too_large', 'held_other'])(
    'the counted answer %s: removed as before, nothing reported (the database counted it)',
    async (word) => {
      h.db.mockImplementation(async () => refusedAnswer(word));
      expect(await refuse()).toEqual({ done: 'removed', objects: 1 });
      removedAsBefore();
      expect(h.report).not.toHaveBeenCalled();
    },
  );

  it.each(['not_a_kind', 'unknown_uploader', 'no_organization', 'something_new'])(
    'the refusal word %s: removed as before, and reported once with the word only',
    async (word) => {
      h.db.mockImplementation(async () => refusedAnswer(word));
      await refuse();
      removedAsBefore();
      expect(h.report).toHaveBeenCalledTimes(1);
      const [, context] = h.report.mock.calls[0]! as unknown as [
        Error,
        { tag: string; extra: Record<string, string> },
      ];
      expect(context.tag).toBe('upload-checks.held');
      expect(context.extra).toEqual({ surface: 'po_attachment', refused: word });
    },
  );

  it.each([
    ['a lock wait', '55P03'],
    ['a statement timeout', '57014'],
    ['not allowed', '42501'],
  ])('a raised error (%s): removed as before, reported with its code only', async (_what, code) => {
    h.db.mockImplementation(async () => ({
      data: null,
      error: { code, message: `held_uploads ${STRICT}` },
    }));
    await refuse();
    removedAsBefore();
    const [, context] = h.report.mock.calls[0]! as unknown as [
      Error,
      { extra: Record<string, string> },
    ];
    expect(context.extra).toEqual({ surface: 'po_attachment', code });
    expect(JSON.stringify(h.report.mock.calls)).not.toContain(PO_ID);
  });

  it('a record that never answers: at the step limit, the original already gone, nothing written', async () => {
    vi.useFakeTimers();
    h.db.mockImplementation(() => new Promise(() => undefined));
    po.put(STRICT, PDF_SCRIPT);
    const pending = holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    await vi.advanceTimersByTimeAsync(STORAGE_STEP_LIMIT_MS + 1);
    expect(await pending).toEqual({ done: 'removed', objects: 1 });
    removedAsBefore();
  });

  it.each([
    ['held is not true', { held: 'yes' }],
    ['a held key that is not a row id', { held_key: '../escape' }],
    ['another bucket', { held_bucket: 'item-images' }],
    ['already_held missing', { already_held: undefined }],
  ])('an answer this build does not take (%s): removed as before', async (_what, over) => {
    h.db.mockImplementation(async () => heldAnswer(over));
    await refuse();
    removedAsBefore();
  });

  it('no service client (as in a test without its key): removed as before, nothing recorded', async () => {
    h.adminThrows = true;
    await refuse();
    expect(h.db).not.toHaveBeenCalled();
    removedAsBefore();
  });

  it('no judged file named: removed as before, nothing read or recorded', async () => {
    po.put(STRICT, PDF_SCRIPT);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
    );
    expect(h.fetchObjectWhole).not.toHaveBeenCalled();
    expect(h.db).not.toHaveBeenCalled();
    removedAsBefore();
  });

  it('a whole read that fails: not held, and removed', async () => {
    po.put(TYPED, PDF_SCRIPT);
    h.fetchObjectWhole.mockResolvedValueOnce(null);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [TYPED],
      'po_attachment',
      'active_content',
      BY,
      toRead(TYPED, PDF_SCRIPT.byteLength),
    );
    expect(h.db).not.toHaveBeenCalled();
    expect(po.objects.size).toBe(0);
    expect(held.objects.size).toBe(0);
  });

  it.each(['too_large', 'empty', 'path_refusal'] as const)(
    'a removal that is not one of the four verdicts (%s) is never held',
    async (why) => {
      po.put(STRICT, PDF_SCRIPT);
      await holdOrRemoveRefused(
        po as unknown as StoredUploadBucket,
        [STRICT],
        'po_attachment',
        why,
        BY,
        inHand(STRICT, PDF_SCRIPT),
      );
      expect(h.db).not.toHaveBeenCalled();
      expect(po.objects.size).toBe(0);
      expect(held.objects.size).toBe(0);
    },
  );

  it.each(['po_scan', 'identify_photo', 'order_signature', 'book_cover'] as const)(
    'a surface whose refused object is never stored (%s) is never held',
    async (surface) => {
      po.put(STRICT, PDF_SCRIPT);
      await holdOrRemoveRefused(
        po as unknown as StoredUploadBucket,
        [STRICT],
        surface,
        'active_content',
        BY,
        inHand(STRICT, PDF_SCRIPT),
      );
      expect(h.db).not.toHaveBeenCalled();
      expect(held.objects.size).toBe(0);
    },
  );
});

describe("the instance's own brakes (S1)", () => {
  const refuseRead = (path: string, by: UploadRemovedBy = BY) => {
    po.put(path, PDF_SCRIPT);
    return holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [path],
      'po_attachment',
      'active_content',
      by,
      toRead(path, PDF_SCRIPT.byteLength),
    );
  };
  const OTHER_USER = '77777777-7777-4777-8777-777777777777';
  const anUploader = (): UploadRemovedBy => ({ organizationId: ORG, userId: randomUUID() });
  const OTHER_ORG = '88888888-8888-4888-8888-888888888888';

  it('an uploader cap is remembered: that uploader costs no read and no record for five minutes, another uploader still does', async () => {
    vi.useFakeTimers();
    h.db.mockImplementation(async () => refusedAnswer('uploader_cap'));
    await refuseRead(STRICT);
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(1);
    expect(recordCalls()).toHaveLength(1);

    await refuseRead(STRICT);
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(1);
    expect(recordCalls()).toHaveLength(1);
    expect(po.objects.size).toBe(0);

    await refuseRead(STRICT, { organizationId: ORG, userId: OTHER_USER });
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(HOLD_CAP_MEMO_MS + 1);
    await refuseRead(STRICT);
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(3);
  });

  it('an organization cap covers its other uploaders, not another organization; a global cap covers everyone', async () => {
    h.db.mockImplementation(async () => refusedAnswer('organization_cap'));
    await refuseRead(STRICT);
    await refuseRead(STRICT, { organizationId: ORG, userId: OTHER_USER });
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(1);
    h.db.mockImplementation(async () => refusedAnswer('global_cap'));
    await refuseRead(STRICT, { organizationId: OTHER_ORG, userId: OTHER_USER });
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(2);
    await refuseRead(STRICT, { organizationId: OTHER_ORG, userId: USER });
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(2);
  });

  it(`at most ${HOLD_READS_AT_ONCE} hold reads at once: one more is deleted as before with no read, and the others are held`, async () => {
    const waiting: Array<() => void> = [];
    h.fetchObjectWhole.mockImplementation(
      (store: BucketDouble, key: string) =>
        new Promise((resolve) => {
          waiting.push(() => resolve(store.objects.get(key)?.bytes ?? null));
        }),
    );
    const keys = Array.from(
      { length: HOLD_READS_AT_ONCE + 1 },
      () => `${ORG}/${PO_ID}/${randomUUID()}.pdf`,
    );
    const running = keys.map((key) => refuseRead(key, anUploader()));
    await vi.waitFor(() => expect(waiting).toHaveLength(HOLD_READS_AT_ONCE));
    // The one past the slots is already deleted, unread and unrecorded.
    const last = await running[HOLD_READS_AT_ONCE]!;
    expect(last).toEqual({ done: 'removed', objects: 1 });
    expect(po.objects.has(keys[HOLD_READS_AT_ONCE]!)).toBe(false);
    expect(recordCalls()).toHaveLength(0);
    for (const go of waiting) go();
    await Promise.all(running);
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(HOLD_READS_AT_ONCE);
    expect(recordCalls()).toHaveLength(HOLD_READS_AT_ONCE);
    expect(held.objects.size).toBe(HOLD_READS_AT_ONCE);
    expect(po.objects.size).toBe(0);
    // The slots are free again: the next read gets one (and answers at once).
    const after = refuseRead(STRICT, anUploader());
    await vi.waitFor(() => expect(waiting).toHaveLength(HOLD_READS_AT_ONCE + 1));
    waiting[HOLD_READS_AT_ONCE]!();
    await after;
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(HOLD_READS_AT_ONCE + 1);
    expect(held.objects.size).toBe(HOLD_READS_AT_ONCE + 1);
  });

  it('one uploader holds at most one read slot at a time: a second at once is deleted as before, another uploader still reads, and the slot comes back (R2-2)', async () => {
    const waiting: Array<() => void> = [];
    h.fetchObjectWhole.mockImplementation(
      (store: BucketDouble, key: string) =>
        new Promise((resolve) => {
          waiting.push(() => resolve(store.objects.get(key)?.bytes ?? null));
        }),
    );
    const k1 = `${ORG}/${PO_ID}/${randomUUID()}.pdf`;
    const k2 = `${ORG}/${PO_ID}/${randomUUID()}.pdf`;
    const k3 = `${ORG}/${PO_ID}/${randomUUID()}.pdf`;
    const first = refuseRead(k1, BY);
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    // The same uploader again: no read, no record, deleted as before.
    expect(await refuseRead(k2, BY)).toEqual({ done: 'removed', objects: 1 });
    expect(po.objects.has(k2)).toBe(false);
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(1);
    expect(recordCalls()).toHaveLength(0);
    // Someone else still gets one of the instance's slots.
    const other = refuseRead(k3, { organizationId: ORG, userId: OTHER_USER });
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    for (const go of waiting) go();
    await Promise.all([first, other]);
    expect(recordCalls()).toHaveLength(2);
    // Finished: the first uploader's slot is free again.
    const again = refuseRead(`${ORG}/${PO_ID}/${randomUUID()}.pdf`, BY);
    await vi.waitFor(() => expect(waiting).toHaveLength(3));
    waiting[2]!();
    await again;
    expect(recordCalls()).toHaveLength(3);
  });

  it('a read that gives nothing frees its slot at once, before the delete', async () => {
    vi.useFakeTimers();
    h.fetchObjectWhole.mockResolvedValue(null);
    po.hang.add('remove');
    const first = Array.from({ length: HOLD_READS_AT_ONCE }, () =>
      refuseRead(`${ORG}/${PO_ID}/${randomUUID()}.pdf`, anUploader()),
    );
    await vi.advanceTimersByTimeAsync(10);
    // Four deletes still waiting; their slots are already free.
    const fifth = refuseRead(`${ORG}/${PO_ID}/${randomUUID()}.pdf`, anUploader());
    await vi.advanceTimersByTimeAsync(10);
    expect(h.fetchObjectWhole).toHaveBeenCalledTimes(HOLD_READS_AT_ONCE + 1);
    await vi.advanceTimersByTimeAsync(STORAGE_STEP_LIMIT_MS + 1);
    await Promise.all([...first, fifth]);
  });

  it('a file whose bytes the check already read takes no slot', async () => {
    const waiting: Array<() => void> = [];
    h.fetchObjectWhole.mockImplementation(
      () =>
        new Promise((resolve) => {
          waiting.push(() => resolve(null));
        }),
    );
    const running = Array.from({ length: HOLD_READS_AT_ONCE }, () =>
      refuseRead(`${ORG}/${PO_ID}/${randomUUID()}.pdf`, anUploader()),
    );
    await vi.waitFor(() => expect(waiting).toHaveLength(HOLD_READS_AT_ONCE));
    po.put(STRICT, PDF_SCRIPT);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(recordCalls()).toHaveLength(1);
    for (const go of waiting) go();
    await Promise.all(running);
  });
});

describe('the same hold, and a place already taken', () => {
  it('the same hold again (already_held) finding its copy there: done, nothing overwritten', async () => {
    const heldKey = randomUUID();
    held.put(heldKey, PDF_SCRIPT);
    h.db.mockImplementation(async () => heldAnswer({ held_key: heldKey, already_held: true }));
    po.put(STRICT, PDF_SCRIPT);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(held.upload).toHaveBeenCalledTimes(1);
    expect(held.objects.get(heldKey)?.bytes).toEqual(PDF_SCRIPT);
    expect(onlyAuditLine().extra).not.toHaveProperty('held');
    expect(h.report).not.toHaveBeenCalled();
  });

  it('a NEW hold finding something at its key: the object there is left alone, the write counts as failed, reported', async () => {
    const heldKey = randomUUID();
    const before = ascii('something else');
    held.put(heldKey, before);
    h.db.mockImplementation(async () => heldAnswer({ held_key: heldKey, already_held: false }));
    po.put(STRICT, PDF_SCRIPT);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      inHand(STRICT, PDF_SCRIPT),
    );
    expect(held.objects.get(heldKey)?.bytes).toEqual(before);
    expect(po.objects.size).toBe(0);
    expect(onlyAuditLine().extra).not.toHaveProperty('held');
    const [, context] = h.report.mock.calls[0]! as unknown as [
      Error,
      { extra: Record<string, string> },
    ];
    expect(context.extra).toEqual({ surface: 'po_attachment', code: 'already_exists' });
  });

  it('a held write that never answers: the original is gone, and the write ends inside the time the check has left', async () => {
    vi.useFakeTimers();
    held.hang.add('upload');
    // A record that takes 5 s leaves the write less than its own 20 s.
    h.db.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(heldAnswer()), 5_000)),
    );
    po.put(STRICT, PDF_SCRIPT);
    let settled = false;
    const pending = withStorageDeadline(
      HOLD_MIN_TIME_LEFT_MS,
      () =>
        holdOrRemoveRefused(
          po as unknown as StoredUploadBucket,
          [STRICT],
          'po_attachment',
          'active_content',
          BY,
          inHand(STRICT, PDF_SCRIPT),
        ),
      () => ({ done: 'removal_failed', objects: 0, code: 'spent' }) as const,
    ).then((answer) => {
      settled = true;
      return answer;
    });
    // It answers at the deadline less the margin the check keeps for its answer.
    await vi.advanceTimersByTimeAsync(HOLD_MIN_TIME_LEFT_MS - HOLD_ANSWER_MARGIN_MS - 100);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toBe(true);
    expect(await pending).toEqual({ done: 'removed', objects: 1 });
    expect(onlyAuditLine().extra).not.toHaveProperty('held');
  });
});

describe('an object too large to hold', () => {
  it('is recorded by its size alone after the delete (kind unknown, never read); the database answers too_large', async () => {
    const size = 26 * 1024 * 1024;
    h.db.mockImplementation(async () => refusedAnswer('too_large'));
    po.put(STRICT, ascii('stand-in'));
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'could_not_check',
      BY,
      { path: STRICT, size, bytes: null },
    );
    expect(recordCalls()[0]).toMatchObject({
      p_kind: 'unknown',
      p_size_bytes: size,
      p_reason: 'upload_could_not_check',
    });
    expect(h.fetchObjectWhole).not.toHaveBeenCalled();
    expect(po.objects.size).toBe(0);
    expect(held.objects.size).toBe(0);
  });
});

describe('reports are throttled: a refusal flood is not a report flood', () => {
  it('the same trouble twice in ten minutes is reported once', async () => {
    h.db.mockImplementation(async () => refusedAnswer('not_a_kind'));
    for (let i = 0; i < 3; i += 1) {
      po.put(STRICT, PDF_SCRIPT);
      await holdOrRemoveRefused(
        po as unknown as StoredUploadBucket,
        [STRICT],
        'po_attachment',
        'active_content',
        BY,
        inHand(STRICT, PDF_SCRIPT),
      );
    }
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});
