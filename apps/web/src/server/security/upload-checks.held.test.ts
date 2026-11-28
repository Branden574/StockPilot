import { createHash, randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Security invariant (part 6, stage 6b): HELD, NOT DELETED. A stored object
// the upload check refuses with one of its four verdicts is held for the
// console, in THE ORDER of the contract: the whole object read, the hold
// recorded, the original removed, then the held copy written with upsert
// false. Every other answer (a cap, another file at a held place, a refusal
// word, an error, no answer in time, a surface that is not held, a removal
// that is not a verdict) removes the object exactly as 6a did. Nothing of the
// file's name, the uploader's path (outside its strict form) or its content
// is ever sent to the database or a report. Tiny made-up files only.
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

import { STORAGE_STEP_LIMIT_MS, withStorageDeadline } from '@/lib/storage-steps';
import { audit } from '@/server/services/audit';
import { BucketDouble, rpcAnswer, StorageDouble } from '@/test/storage-double';

import {
  checkStoredUpload,
  holdOrRemoveRefused,
  HOLD_MIN_TIME_LEFT_MS,
  resetHeldReportsForTests,
  type StoredUploadBucket,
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
  resetHeldReportsForTests();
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

describe('THE ORDER: read whole, record, remove the original, then write the held copy', () => {
  it('a refused PO attachment is held: one record, the original gone, the copy at the row id, octet-stream, upsert false', async () => {
    po.put(STRICT, PDF_SCRIPT);
    const out = await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
      {
        path: STRICT,
        size: PDF_SCRIPT.byteLength,
        bytes: PDF_SCRIPT,
      },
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
    // The record, then the removal, then the held write.
    const recordAt = h.db.mock.invocationCallOrder[0]!;
    const removeAt = po.remove.mock.invocationCallOrder[0]!;
    const writeAt = held.upload.mock.invocationCallOrder[0]!;
    expect(recordAt).toBeLessThan(removeAt);
    expect(removeAt).toBeLessThan(writeAt);
    // No link to a held copy, ever.
    expect(held.createSignedUrl).not.toHaveBeenCalled();
    expect(held.getPublicUrl).not.toHaveBeenCalled();

    const line = onlyAuditLine();
    expect(line.event).toBe('security.upload_refused_removed');
    expect(line.extra).toEqual({
      surface: 'po_attachment',
      why: 'active_content',
      objects: 1,
      held: 1,
    });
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
    );
    const [args] = recordCalls();
    expect(args!.p_original_key).toBeNull();
    expect(args!.p_object_ref).toBe(sha(`po-attachments/${TYPED}`));
    expect(JSON.stringify(h.db.mock.calls)).not.toContain(NAME);
    expect(JSON.stringify(h.db.mock.calls)).not.toContain(PO_ID);
    // Read whole from storage first (no bytes were in hand).
    expect(po.info).toHaveBeenCalledWith(TYPED);
    expect(h.fetchObjectWhole).toHaveBeenCalledWith(po, TYPED, PDF_SCRIPT.byteLength);
    expect(held.objects.size).toBe(1);
  });

  it('through the finalize check: an item photo and its thumbnail, refused, are two holds of their own surfaces', async () => {
    const thumb = ascii('<html>also not a picture</html>');
    images.put(PHOTO_KEY, HTML);
    images.put(THUMB_KEY, thumb);
    const out = await checkStoredUpload(images as unknown as StoredUploadBucket, PHOTO_KEY, {
      surface: 'item_photo',
      organizationId: ORG,
      accept: ['png', 'jpeg', 'webp'],
      maxBytes: 10 * 1024 * 1024,
      removeOnRefusal: [PHOTO_KEY, THUMB_KEY],
      stillNamed: async () => false,
      removedBy: BY,
      unreadableMessage: 'This photo could not be read.',
    });
    expect(out).toMatchObject({ ok: false, family: 'wrong_type' });
    const calls = recordCalls();
    expect(calls.map((c) => [c.p_surface, c.p_original_key, c.p_reason])).toEqual([
      ['item_photo', PHOTO_KEY, 'upload_wrong_type'],
      ['item_photo_thumb', THUMB_KEY, 'upload_wrong_type'],
    ]);
    expect(calls.map((c) => c.p_object_ref)).toEqual([
      sha(`item-images/${PHOTO_KEY}`),
      sha(`item-images/${THUMB_KEY}`),
    ]);
    expect(images.objects.size).toBe(0);
    expect(held.objects.size).toBe(2);
    expect(onlyAuditLine().extra).toMatchObject({ objects: 2, held: 2 });
  });

  it('a record still naming the object: kept, nothing read, recorded or held (6a unchanged)', async () => {
    images.put(PHOTO_KEY, HTML);
    await checkStoredUpload(images as unknown as StoredUploadBucket, PHOTO_KEY, {
      surface: 'item_photo',
      organizationId: ORG,
      accept: ['png'],
      maxBytes: 10 * 1024 * 1024,
      removeOnRefusal: [PHOTO_KEY],
      stillNamed: async () => true,
      removedBy: BY,
      unreadableMessage: 'This photo could not be read.',
    });
    expect(h.db).not.toHaveBeenCalled();
    expect(images.objects.has(PHOTO_KEY)).toBe(true);
    expect(held.objects.size).toBe(0);
    expect(onlyAuditLine().event).toBe('security.upload_refused_kept');
  });

  it('the original removal fails: the held copy is still written (the row exists), and the line says removal_failed and held', async () => {
    po.put(STRICT, PDF_SCRIPT);
    po.failNext.set('remove', 1);
    const out = await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
    );
    expect(out).toMatchObject({ done: 'removal_failed' });
    expect(held.objects.size).toBe(1);
    expect(onlyAuditLine()).toMatchObject({
      event: 'security.upload_refused_removal_failed',
      extra: { held: 1 },
    });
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

  it('a record that never answers: at the step limit, removed as before', async () => {
    vi.useFakeTimers();
    h.db.mockImplementation(() => new Promise(() => undefined));
    po.put(STRICT, PDF_SCRIPT);
    const pending = holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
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

  it('a whole read that fails: that object is not held, and is removed', async () => {
    po.put(TYPED, PDF_SCRIPT);
    h.fetchObjectWhole.mockResolvedValueOnce(null);
    await holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [TYPED],
      'po_attachment',
      'active_content',
      BY,
    );
    expect(h.db).not.toHaveBeenCalled();
    expect(po.objects.size).toBe(0);
    expect(held.objects.size).toBe(0);
  });

  it('less than the hold needs left of the finalize deadline: removed as before, nothing read or recorded', async () => {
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
        ),
      () => ({ done: 'removal_failed', objects: 0, code: 'spent' }) as const,
    );
    expect(out).toEqual({ done: 'removed', objects: 1 });
    expect(h.db).not.toHaveBeenCalled();
    expect(po.info).not.toHaveBeenCalled();
    removedAsBefore();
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
      );
      expect(h.db).not.toHaveBeenCalled();
      expect(held.objects.size).toBe(0);
    },
  );
});

describe('the same hold, and a place already taken', () => {
  it('the same hold again (already_held) finding its copy there: done, counted as held, nothing overwritten', async () => {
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
    );
    expect(held.upload).toHaveBeenCalledTimes(1);
    expect(held.objects.get(heldKey)?.bytes).toEqual(PDF_SCRIPT);
    expect(onlyAuditLine().extra).toMatchObject({ held: 1 });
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

  it('a held write that never answers: the original is gone, the line has no held count', async () => {
    vi.useFakeTimers();
    held.hang.add('upload');
    po.put(STRICT, PDF_SCRIPT);
    const pending = holdOrRemoveRefused(
      po as unknown as StoredUploadBucket,
      [STRICT],
      'po_attachment',
      'active_content',
      BY,
    );
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await pending).toEqual({ done: 'removed', objects: 1 });
    expect(onlyAuditLine().extra).not.toHaveProperty('held');
  });
});

describe('an object too large to hold', () => {
  it('is recorded by its size alone (kind unknown, never read); the database answers too_large and it is removed', async () => {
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
      );
    }
    expect(h.report).toHaveBeenCalledTimes(1);
  });
});
