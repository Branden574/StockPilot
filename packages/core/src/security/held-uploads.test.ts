import { describe, expect, it } from 'vitest';

import {
  HELD_RELEASE_SENTENCE,
  HELD_REMOVE_SENTENCE,
  HELD_UPLOAD_KEY_FORMS,
  HELD_UPLOAD_RELEASE_SURFACES,
  HELD_UPLOAD_SURFACES,
  HELD_UPLOADS_WORDS,
  heldDaysLeft,
  heldHistoryLine,
  heldSizeLabel,
  heldSurfaceOfObject,
  heldUploadKeptKey,
  heldUploadReleaseOffered,
  isHeldUploadFamily,
  isLowerUuid,
  readHeldUploadCounts,
  readHeldUploadHistory,
  readHeldUploadList,
} from './held-uploads';

// Made-up ids only (the repository is public).
const ORG = '0b6b0000-0000-4000-8000-000000000001';
const OTHER = '0b6b0000-0000-4000-8000-000000000002';
const A = '0b6b0000-0000-4000-8000-0000000000aa';
const B = '0b6b0000-0000-4000-8000-0000000000bb';
const HASH = 'a'.repeat(64);

describe('the strict key forms (0483): a kept key never carries a name', () => {
  it('keeps the strict form of each surface that has one, in its own organization', () => {
    expect(heldUploadKeptKey('item_photo', ORG, `${ORG}/items/${A}/${B}.webp`)).toBe(
      `${ORG}/items/${A}/${B}.webp`,
    );
    expect(
      heldUploadKeptKey('item_photo_thumb', ORG, `${ORG}/items/${A}/${B}-thumb.webp`),
    ).not.toBeNull();
    expect(heldUploadKeptKey('procedure_video', ORG, `${ORG}/${A}/${B}.mp4`)).not.toBeNull();
    expect(
      heldUploadKeptKey('procedure_poster', ORG, `${ORG}/${A}/${B}.poster.jpg`),
    ).not.toBeNull();
    expect(heldUploadKeptKey('po_import_file', ORG, `${ORG}/po-imports/${A}.csv`)).not.toBeNull();
    expect(
      heldUploadKeptKey('po_import_file', ORG, `${ORG}/po-imports/${HASH}.pdf`),
    ).not.toBeNull();
    expect(heldUploadKeptKey('po_attachment', ORG, `${ORG}/${A}/${B}.pdf`)).not.toBeNull();
    expect(heldUploadKeptKey('order_attachment', ORG, `${ORG}/${A}/${B}`)).not.toBeNull();
    expect(heldUploadKeptKey('order_attachment', ORG, `${ORG}/${A}/${B}.heif`)).not.toBeNull();
  });

  it('keeps nothing for a key a person could have named, or another organization, or a surface never put back', () => {
    // A name, capitals, an extension off the list, a folder of another organization, too long.
    expect(
      heldUploadKeptKey('po_import_file', ORG, `${ORG}/po-imports/my-supplier-invoice.pdf`),
    ).toBeNull();
    expect(
      heldUploadKeptKey('po_attachment', ORG, `${ORG}/${A}/${B.toUpperCase()}.pdf`),
    ).toBeNull();
    expect(heldUploadKeptKey('po_attachment', ORG, `${ORG}/${A}/${B}.exe`)).toBeNull();
    expect(heldUploadKeptKey('po_attachment', ORG, `${OTHER}/${A}/${B}.pdf`)).toBeNull();
    expect(heldUploadKeptKey('item_photo', ORG, `${ORG}/items/${A}/abc123def456.jpg`)).toBeNull();
    expect(
      heldUploadKeptKey('po_import_file', ORG, `${ORG}/po-imports/${A}.csv${'x'.repeat(200)}`),
    ).toBeNull();
    for (const surface of ['avatar', 'org_logo', 'support_screenshot'] as const) {
      expect(HELD_UPLOAD_KEY_FORMS[surface]).toBeNull();
      expect(heldUploadKeptKey(surface, ORG, `${ORG}/${A}.png`)).toBeNull();
    }
  });

  it('each object of a two-object refusal is held as what it is', () => {
    expect(heldSurfaceOfObject('item_photo', `${ORG}/items/${A}/${B}-thumb.webp`)).toBe(
      'item_photo_thumb',
    );
    expect(heldSurfaceOfObject('item_photo_thumb', `${ORG}/items/${A}/${B}.jpg`)).toBe(
      'item_photo',
    );
    expect(heldSurfaceOfObject('procedure_video', `${ORG}/${A}/${B}.poster.jpg`)).toBe(
      'procedure_poster',
    );
    expect(heldSurfaceOfObject('procedure_poster', `${ORG}/${A}/${B}.mp4`)).toBe('procedure_video');
    expect(heldSurfaceOfObject('po_attachment', `${ORG}/${A}/${B}-thumb.webp`)).toBe(
      'po_attachment',
    );
  });

  it('only a PO import file is offered Release in this release (Q10)', () => {
    expect(HELD_UPLOAD_RELEASE_SURFACES).toEqual(['po_import_file']);
    expect(HELD_UPLOAD_SURFACES.filter(heldUploadReleaseOffered)).toEqual(['po_import_file']);
  });

  it('the four families only', () => {
    expect(
      ['wrong_type', 'active_content', 'hidden_file', 'could_not_check'].every(isHeldUploadFamily),
    ).toBe(true);
    for (const not of ['too_large', 'empty', 'path_refusal', 'in_use', 'toString', '__proto__']) {
      expect(isHeldUploadFamily(not), not).toBe(false);
    }
    expect(isLowerUuid(A)).toBe(true);
    expect(isLowerUuid(A.toUpperCase())).toBe(false);
    expect(isLowerUuid(`${A}.bin`)).toBe(false);
  });
});

function item(over: Record<string, unknown> = {}) {
  return {
    id: A,
    organization_id: ORG,
    organization_name: 'Example Org',
    organization_deleted: false,
    surface: 'po_import_file',
    kind: 'pdf',
    size_bytes: 2048,
    reason: 'upload_active_content',
    uploaded_by: B,
    uploader_deleted: false,
    held_at: '2026-11-20T10:00:00.000000+00:00',
    expires_at: '2026-12-20T10:00:00.000000+00:00',
    state: 'held',
    closed_at: null,
    closed_by: null,
    closer_deleted: false,
    expired_why: null,
    original_bucket: 'po-imports',
    releasable: true,
    busy: false,
    busy_action: null,
    purge_due: null,
    ...over,
  };
}

describe('the readers check the answers against the contract', () => {
  it('reads a list page, and ignores a key it does not read', () => {
    const read = readHeldUploadList({
      refused: null,
      generated_at: '2026-11-28T00:00:00Z',
      state: 'held',
      items: [item({ later_key: 1 })],
      next_cursor: '2026-11-20T10:00:00.000000Z|' + A,
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.items[0]).toMatchObject({
      id: A,
      surface: 'po_import_file',
      sizeBytes: 2048,
      releasable: true,
    });
    expect(read.value.nextCursor).toContain('|');
    // Never the original key or the object reference: the reader has no field for them.
    expect(Object.keys(read.value.items[0]!)).not.toContain('originalKey');
  });

  it('a key it reads, missing or of another type, is a failed read with where', () => {
    const bad = readHeldUploadList({
      refused: null,
      generated_at: 'x',
      state: 'held',
      items: [item({ size_bytes: '-1' })],
      next_cursor: null,
    });
    expect(bad).toEqual({ ok: false, where: 'list.items[0].size_bytes' });
    expect(
      readHeldUploadList({
        refused: null,
        generated_at: 'x',
        state: 'held',
        items: [item({ surface: 'book_cover' })],
        next_cursor: null,
      }),
    ).toMatchObject({ ok: false });
    expect(readHeldUploadList(null)).toMatchObject({ ok: false });
  });

  it('a refused list reads its word and no items', () => {
    const read = readHeldUploadList({
      refused: 'not_a_cursor',
      generated_at: 'x',
      state: 'held',
      items: [],
      next_cursor: null,
    });
    expect(read).toMatchObject({ ok: true, refused: 'not_a_cursor' });
  });

  it('reads the counts, numeric strings included', () => {
    const read = readHeldUploadCounts({
      generated_at: 'x',
      held: {
        rows: 2,
        bytes: '3000',
        oldest_held_at: null,
        organizations: 1,
        releasable: 1,
        purge_due: 0,
        busy: 0,
        expiring_within_7_days: 0,
        by_surface: { po_import_file: 2 },
        by_reason: { upload_wrong_type: 2 },
      },
      closed_last_30_days: { released: 0, removed: 1, expired: 0 },
      refused_today: {
        uploader_cap: 0,
        organization_cap: 0,
        global_cap: 0,
        too_large: 1,
        held_other: 0,
      },
      refused_last_7_days: {
        uploader_cap: 3,
        organization_cap: 0,
        global_cap: 0,
        too_large: 1,
        held_other: 2,
      },
      limits: {},
      at_limit: { global: false, organizations: 0, uploaders: 1 },
    });
    expect(read).toMatchObject({
      ok: true,
      value: { held: { rows: 2, bytes: 3000 }, refusedLast7Days: { held_other: 2 } },
    });
  });

  it('reads a history and only fixed words of its detail', () => {
    const read = readHeldUploadHistory({
      refused: null,
      id: A,
      truncated: false,
      events: [
        {
          event: 'abandoned',
          actor_user_id: B,
          actor_deleted: false,
          happened_at: 'x',
          detail: { action: 'release', why: 'check_refused' },
        },
        { event: 'held', actor_user_id: null, actor_deleted: false, happened_at: 'x', detail: {} },
      ],
    });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(heldHistoryLine(read.value.events[0]!)).toBe(
      'Release given up: the file still failed the checks',
    );
    expect(heldHistoryLine(read.value.events[1]!)).toBe('Held by the upload checks');
  });
});

describe('the console words', () => {
  it('days left and sizes', () => {
    const now = Date.parse('2026-11-28T00:00:00Z');
    expect(heldDaysLeft('2026-12-20T10:00:00Z', now)).toBe(22);
    expect(heldDaysLeft('2026-11-01T00:00:00Z', now)).toBe(0);
    expect(heldDaysLeft(null, now)).toBeNull();
    expect(heldSizeLabel(512)).toBe('512 B');
    expect(heldSizeLabel(2048)).toBe('2.0 KB');
    expect(heldSizeLabel(26_214_400)).toBe('25.0 MB');
  });

  it('no sentence offers a preview, a download or a link', () => {
    const all = [
      ...Object.values(HELD_RELEASE_SENTENCE),
      ...Object.values(HELD_REMOVE_SENTENCE),
    ].join(' ');
    expect(all).not.toMatch(/preview|download|open the file|link/i);
  });

  it('a Release that could not be confirmed says the file may already be back, never that nothing changed (S5)', () => {
    expect(HELD_RELEASE_SENTENCE.unconfirmed).toBe(
      'This could not be confirmed: the file may already be back where it was uploaded. Check the list again.',
    );
    expect(HELD_RELEASE_SENTENCE.unconfirmed).not.toMatch(/Nothing was changed/);
  });

  it('a lost claim says a put-back was taken away only when one was; otherwise it says nothing was taken away (R2-4)', () => {
    expect(HELD_RELEASE_SENTENCE.claim_lost).toMatch(/has been taken away again/);
    expect(HELD_RELEASE_SENTENCE.claim_lost_nothing_taken).not.toMatch(/taken away again|put back/);
    expect(HELD_RELEASE_SENTENCE.claim_lost_nothing_taken).toMatch(/Nothing of this try was taken away/);
    expect(HELD_RELEASE_SENTENCE.claim_lost_nothing_taken).toMatch(/stays held/);
  });

  it('the subline and the note under a press claim only what holds (S6, MF2)', () => {
    expect(HELD_UPLOADS_WORDS.subline).toMatch(/removes each one within about 30 days\./);
    expect(HELD_UPLOADS_WORDS.subline).toMatch(
      /Only the server reads them and only this console lists them: the app has no preview or download for a held file\./,
    );
    expect(HELD_UPLOADS_WORDS.subline).not.toMatch(/at most|anywhere else|Nobody/);
    // The organization's audit log has nothing of a press (MF2).
    expect(HELD_UPLOADS_WORDS.recorded).toBe('Recorded in the file’s history.');
  });
});
