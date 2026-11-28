import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Held files in the platform console and the retention job (part 6, stage
// 6b; CONTRACT sections 4 and 5, W1 to W4). The presses and the job run the
// upload check's own storage steps against a double of Supabase Storage that
// answers as storage does (src/test/storage-double.ts), and a database double
// that answers each held_upload_* function in the contract's words.
// Pinned:
//   RELEASE (a PO import file only): claim; an import must still name the
//   key; the held copy read back on the server; checked again exactly as the
//   parse checks it; put back with upsert false; "already there" is done only
//   when it is the same bytes (W3); closed; only then the held copy deleted.
//   A close that answers claim_lost takes back what THIS attempt put back,
//   only while the object there is still those bytes (W4), and keeps the
//   held copy. A close with no answer takes nothing back and says the file
//   may already be back (S5). Nothing of a press reaches the organization's
//   audit log (MF2).
//   REMOVE: claim; the held copy deleted (or confirmed not there); closed.
//   RETENTION: claim, delete, confirm ONLY what storage confirmed gone; the
//   sweep lists every page in a stable order before it deletes (W2), skips
//   folder entries and objects younger than 15 minutes, asks the primary by
//   the default POST call (W1), and deletes only what it asked about and the
//   database named.
// Made-up ids and tiny made-up files only.
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  db: vi.fn(),
  fetchObjectWhole: vi.fn(),
  report: vi.fn(async (..._a: unknown[]) => undefined),
  admin: null as unknown,
  imports: [] as Array<Record<string, unknown>>,
  importsError: null as unknown,
  importsOrder: [] as Array<[string, unknown]>,
  names: vi.fn(async (_ids: readonly string[]) => [] as Array<Record<string, unknown>>),
}));
vi.mock('@/lib/storage-object-prefix', () => ({
  fetchObjectPrefix: vi.fn(),
  fetchObjectWindow: vi.fn(),
  fetchObjectWhole: h.fetchObjectWhole,
  SNIFF_PREFIX_BYTES: 4096,
  STORAGE_WHOLE_READ_LIMIT_MS: 20_000,
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => h.admin }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.report }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    throw new Error('outside a request');
  }),
}));
vi.mock('@/server/services/lib/fetch-by-ids', () => ({
  fetchAllRowsByIds: (ids: readonly string[]) => h.names(ids),
  rawErrorText: (e: unknown) => (e instanceof Error ? e.message : 'error'),
}));

import { audit } from '@/server/services/audit';
import { BucketDouble, rpcAnswer, StorageDouble } from '@/test/storage-double';

import {
  readHeldUploadHistoryView,
  readHeldUploads,
  releaseHeldUpload,
  removeHeldUpload,
  runHeldUploadsRetention,
  HELD_RETENTION_BATCH,
  HELD_RETENTION_ROUNDS,
  HELD_SWEEP_PAGE_SIZE,
} from './held-uploads';

const auditMock = vi.mocked(audit);
const HELD = 'held-uploads';
const ORG = '0b000000-0000-4000-8000-000000000001';
const ACTOR = { userId: '0a000000-0000-4000-8000-000000000001', email: 'operator@example.test' };
const UPLOADER = '0c000000-0000-4000-8000-000000000001';
const ID = '0d000000-0000-4000-8000-000000000001';
const CLAIM = '0e000000-0000-4000-8000-000000000001';
const IMPORT_FILE = '0f000000-0000-4000-8000-000000000001';
const KEY = `${ORG}/po-imports/${IMPORT_FILE}.csv`;

const ascii = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
/** A plain CSV that passes the text rule. */
const CSV = ascii('sku,qty\nA-100,2\nB-200,5\n');
/** Not text: a few binary bytes a CSV import refuses. */
const NOT_TEXT = Uint8Array.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x00, 0x10]);

let storage: StorageDouble;
let held: BucketDouble;
let poImports: BucketDouble;
/** The database's answers, by function, in call order. */
let answers: Record<string, Array<unknown | (() => unknown)>>;

function answerFor(name: string, args: unknown): unknown {
  const queue = answers[name];
  if (!queue || queue.length === 0)
    throw new Error(`no answer for ${name} ${JSON.stringify(args)}`);
  const next = queue.length > 1 ? queue.shift() : queue[0];
  return typeof next === 'function' ? (next as () => unknown)() : next;
}

const ok = (data: unknown) => ({ data, error: null });

/** held_upload_claim's answer for a release of a PO import file. */
function claimAnswer(over: Record<string, unknown> = {}) {
  return ok({
    claimed: true,
    refused: null,
    id: ID,
    action: 'release',
    claim_id: CLAIM,
    claim_expires_at: '2026-11-28T12:15:00.000Z',
    state: 'held',
    held_bucket: HELD,
    held_key: ID,
    original_bucket: 'po-imports',
    original_key: KEY,
    surface: 'po_import_file',
    kind: 'text',
    size_bytes: CSV.byteLength,
    organization_id: ORG,
    reason: 'upload_wrong_type',
    ...over,
  });
}
const closed = ok({
  closed: true,
  refused: null,
  id: ID,
  state: 'released',
  closed_at: '2026-11-28T12:01:00.000Z',
});
const closeRefused = (word: string) =>
  ok({ closed: false, refused: word, id: ID, state: 'held', closed_at: null });
const abandoned = ok({ abandoned: true, refused: null, id: ID, state: 'held' });

function calls(name: string): Array<Record<string, unknown>> {
  return h.db.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Record<string, unknown>);
}

/** admin.from('po_imports').select(...).eq(...).eq(...).order(...).order(...).limit(1).abortSignal(...) */
function fromDouble(table: string) {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: (column: string, options: unknown) => {
      h.importsOrder.push([column, options]);
      return chain;
    },
    limit: () => chain,
    abortSignal: () =>
      Promise.resolve(
        table === 'po_imports'
          ? { data: h.importsError ? null : h.imports, error: h.importsError }
          : { data: [], error: null },
      ),
  };
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  storage = new StorageDouble();
  held = storage.bucket(HELD);
  poImports = storage.bucket('po-imports');
  answers = { held_upload_abandon: [abandoned] };
  h.imports = [{ id: randomUUID(), source_type: 'csv', status: 'parsed' }];
  h.importsError = null;
  h.importsOrder = [];
  h.db.mockImplementation(async (name: string, args: unknown) => answerFor(name, args));
  h.admin = {
    rpc: (name: string, args?: unknown, options?: unknown) => {
      if (options !== undefined)
        throw new Error('a held files call must be the default POST, with no options');
      return rpcAnswer(() => h.db(name, args));
    },
    storage,
    from: (table: string) => fromDouble(table),
  };
  h.fetchObjectWhole.mockImplementation(async (store: BucketDouble, key: string, size: number) => {
    const o = store.objects.get(key);
    return o && o.bytes.byteLength === size ? o.bytes : null;
  });
});

describe('Release (a PO import file only)', () => {
  it('passes again: put back at its key with upsert false, closed, then the held copy deleted; no organization audit row', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [closed];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('released');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(CSV);
    expect(poImports.upload).toHaveBeenCalledWith(KEY, CSV, {
      contentType: 'text/plain',
      upsert: false,
    });
    expect(held.objects.has(ID)).toBe(false);
    // Closed before the held copy went.
    expect(h.db.mock.invocationCallOrder[1]!).toBeLessThan(
      held.remove.mock.invocationCallOrder[0]!,
    );
    expect(calls('held_upload_claim')).toEqual([
      { p_id: ID, p_action: 'release', p_actor_user_id: ACTOR.userId },
    ]);
    expect(calls('held_upload_mark_released')).toEqual([
      { p_id: ID, p_claim_id: CLAIM, p_actor_user_id: ACTOR.userId },
    ]);
    expect(calls('held_upload_abandon')).toEqual([]);
    // Read back on the server, never by a link.
    expect(held.download).toHaveBeenCalledTimes(1);
    expect(held.createSignedUrl).not.toHaveBeenCalled();
    // The press is in the held file's own history only (MF2).
    expect(auditMock).not.toHaveBeenCalled();
    // The import it checks against is chosen in a fixed order (S10).
    expect(h.importsOrder).toEqual([
      ['created_at', { ascending: false }],
      ['id', { ascending: false }],
    ]);
  });

  it('still fails the check the parse runs: nothing put back, given up as check_refused, still held', async () => {
    held.put(ID, NOT_TEXT);
    answers.held_upload_claim = [claimAnswer({ size_bytes: NOT_TEXT.byteLength })];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('still_fails');
    expect(poImports.upload).not.toHaveBeenCalled();
    expect(held.objects.has(ID)).toBe(true);
    expect(calls('held_upload_abandon')).toEqual([
      { p_id: ID, p_claim_id: CLAIM, p_actor_user_id: ACTOR.userId, p_why: 'check_refused' },
    ]);
    expect(calls('held_upload_mark_released')).toEqual([]);
  });

  it('checks as the import reads it: a PDF import refuses a CSV-looking file', async () => {
    held.put(ID, CSV);
    h.imports = [{ id: randomUUID(), source_type: 'pdf', status: 'parsed' }];
    answers.held_upload_claim = [claimAnswer()];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('still_fails');
  });

  it('W3: the same bytes already at the key (an earlier attempt) is done: closed, nothing overwritten or taken back', async () => {
    held.put(ID, CSV);
    poImports.put(KEY, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [closed];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('released');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(CSV);
    expect(poImports.remove).not.toHaveBeenCalled();
  });

  it('W3: other bytes at the key: the place is taken, nothing written, still held', async () => {
    const newer = ascii('sku,qty\nC-300,9\n');
    held.put(ID, CSV);
    poImports.put(KEY, newer);
    answers.held_upload_claim = [claimAnswer()];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('place_taken');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(newer);
    expect(held.objects.has(ID)).toBe(true);
    expect(calls('held_upload_abandon')[0]).toMatchObject({ p_why: 'storage_error' });
    expect(calls('held_upload_mark_released')).toEqual([]);
  });

  it('W3: other bytes of the same size at the key are still another file (compared by hash)', async () => {
    const same = ascii('sku,qty\nA-100,3\nB-200,5\n');
    expect(same.byteLength).toBe(CSV.byteLength);
    held.put(ID, CSV);
    poImports.put(KEY, same);
    answers.held_upload_claim = [claimAnswer()];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('place_taken');
  });

  it('W4: the claim was lost after the put-back: what THIS attempt put back is taken back, the held copy kept', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [closeRefused('claim_lost')];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('claim_lost');
    expect(poImports.objects.has(KEY)).toBe(false);
    expect(held.objects.get(ID)?.bytes).toEqual(CSV);
    expect(held.remove).not.toHaveBeenCalled();
  });

  it('W4: a newer upload at the key by the time of the take-back is left alone', async () => {
    const newer = ascii('sku,qty\nZ-900,1\n');
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [
      () => {
        // Someone uploads again at the same key between the put-back and the close.
        poImports.put(KEY, newer);
        return closeRefused('claim_lost');
      },
    ];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('claim_lost_nothing_taken');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(newer);
    expect(poImports.remove).not.toHaveBeenCalled();
  });

  it('W4: an "already there" from an earlier attempt is never taken back, even when this close is refused', async () => {
    held.put(ID, CSV);
    poImports.put(KEY, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [closeRefused('claim_lost')];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('claim_lost_nothing_taken');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(CSV);
  });

  it('a close with no answer may have landed: nothing is taken back, the claim given up, the held copy kept, and it says so (S5)', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [
      { data: null, error: { code: '57014', message: 'canceling statement' } },
    ];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('unconfirmed');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(CSV);
    expect(held.objects.has(ID)).toBe(true);
    expect(calls('held_upload_abandon')[0]).toMatchObject({ p_why: 'cancelled' });
  });

  it.each([
    ['claim_lost', false],
    ['not_releasable', true],
  ])(
    'a close refused (%s) whose take-back storage does not finish: unconfirmed, never "nothing was changed" (S5)',
    async (word, givenUp) => {
      held.put(ID, CSV);
      answers.held_upload_claim = [claimAnswer()];
      answers.held_upload_mark_released = [closeRefused(word)];
      poImports.failNext.set('remove', 1);
      expect(await releaseHeldUpload(ACTOR, ID)).toBe('unconfirmed');
      expect(poImports.objects.get(KEY)?.bytes).toEqual(CSV);
      expect(held.objects.get(ID)?.bytes).toEqual(CSV);
      expect(calls('held_upload_abandon').length > 0).toBe(givenUp);
    },
  );

  it('a close that says an earlier call released it: nothing taken back', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [closeRefused('not_held')];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('not_held');
    expect(poImports.objects.get(KEY)?.bytes).toEqual(CSV);
  });

  it('the organization deleted since the claim: what was put back is taken back, not_releasable', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer()];
    answers.held_upload_mark_released = [closeRefused('not_releasable')];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('not_releasable');
    expect(poImports.objects.has(KEY)).toBe(false);
  });

  it.each([
    [
      'a PO attachment (not offered in the first release)',
      { surface: 'po_attachment', original_bucket: 'po-attachments' },
      'not_offered',
    ],
    ['no kept key', { original_key: null }, 'not_releasable'],
    ['no organization', { organization_id: null }, 'not_releasable'],
    ['another bucket', { original_bucket: 'item-images' }, 'not_releasable'],
  ])('%s: given up, nothing read or put back', async (_what, over, outcome) => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer(over)];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe(outcome);
    expect(held.download).not.toHaveBeenCalled();
    expect(poImports.upload).not.toHaveBeenCalled();
    expect(calls('held_upload_abandon')[0]).toMatchObject({ p_why: 'cancelled' });
  });

  it.each([
    ['no import names the key', [] as Array<Record<string, unknown>>],
    ['the import was approved', [{ id: 'x', source_type: 'csv', status: 'approved' }]],
    ['the import was cancelled', [{ id: 'x', source_type: 'csv', status: 'canceled' }]],
  ])('%s: there is nowhere to put it back', async (_what, rows) => {
    held.put(ID, CSV);
    h.imports = rows;
    answers.held_upload_claim = [claimAnswer()];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('nothing_names_it');
    expect(poImports.upload).not.toHaveBeenCalled();
  });

  it('the held copy is not in storage: object_missing, given up as such', async () => {
    answers.held_upload_claim = [claimAnswer()];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('object_missing');
    expect(calls('held_upload_abandon')[0]).toMatchObject({ p_why: 'object_missing' });
  });

  it('a held copy of another size than recorded is not judged: storage_error', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [claimAnswer({ size_bytes: CSV.byteLength + 1 })];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('storage_error');
    expect(poImports.upload).not.toHaveBeenCalled();
  });

  it.each(['busy', 'not_held', 'not_found', 'not_releasable'])(
    'a claim refused (%s): its word, and nothing read',
    async (word) => {
      answers.held_upload_claim = [ok({ claimed: false, refused: word, id: ID })];
      expect(await releaseHeldUpload(ACTOR, ID)).toBe(word);
      expect(held.download).not.toHaveBeenCalled();
    },
  );

  it('a claim this build cannot read is given up at once', async () => {
    answers.held_upload_claim = [claimAnswer({ held_key: randomUUID() })];
    expect(await releaseHeldUpload(ACTOR, ID)).toBe('failed');
    expect(calls('held_upload_abandon')[0]).toMatchObject({
      p_why: 'cancelled',
      p_claim_id: CLAIM,
    });
  });

  it('an id that is not a row id is not found, and nothing is called', async () => {
    expect(await releaseHeldUpload(ACTOR, 'not-a-uuid')).toBe('not_found');
    expect(h.db).not.toHaveBeenCalled();
  });
});

describe('Remove', () => {
  const removeClaim = () =>
    claimAnswer({ action: 'remove', original_bucket: null, original_key: null });
  const removed = ok({
    closed: true,
    refused: null,
    id: ID,
    state: 'removed',
    closed_at: '2026-11-28T12:01:00.000Z',
  });

  it('deletes the held copy, then closes as removed; no organization audit row', async () => {
    held.put(ID, CSV);
    answers.held_upload_claim = [removeClaim()];
    answers.held_upload_mark_removed = [removed];
    expect(await removeHeldUpload(ACTOR, ID)).toBe('removed');
    expect(held.objects.has(ID)).toBe(false);
    expect(held.remove.mock.invocationCallOrder[0]!).toBeLessThan(
      h.db.mock.invocationCallOrder[1]!,
    );
    expect(calls('held_upload_claim')).toEqual([
      { p_id: ID, p_action: 'remove', p_actor_user_id: ACTOR.userId },
    ]);
    expect(auditMock).not.toHaveBeenCalled();
  });

  it('a held copy already gone (confirmed by a listing) still closes as removed', async () => {
    answers.held_upload_claim = [removeClaim()];
    answers.held_upload_mark_removed = [removed];
    expect(await removeHeldUpload(ACTOR, ID)).toBe('removed');
    expect(held.list).toHaveBeenCalled();
  });

  it('a delete storage refuses: given up as storage_error, still held, not closed', async () => {
    held.put(ID, CSV);
    held.failNext.set('remove', 1);
    answers.held_upload_claim = [removeClaim()];
    expect(await removeHeldUpload(ACTOR, ID)).toBe('storage_error');
    expect(held.objects.has(ID)).toBe(true);
    expect(calls('held_upload_mark_removed')).toEqual([]);
    expect(calls('held_upload_abandon')[0]).toMatchObject({ p_why: 'storage_error' });
    expect(auditMock).not.toHaveBeenCalled();
  });

  it.each([
    ['claim_lost', 'claim_lost'],
    ['not_held', 'not_held'],
    ['wrong_claim', 'failed'],
  ])('a close refused (%s) answers %s, with no audit line', async (word, outcome) => {
    held.put(ID, CSV);
    answers.held_upload_claim = [removeClaim()];
    answers.held_upload_mark_removed = [closeRefused(word)];
    expect(await removeHeldUpload(ACTOR, ID)).toBe(outcome);
    expect(auditMock).not.toHaveBeenCalled();
  });
});

describe("the console's reads", () => {
  const item = (over: Record<string, unknown> = {}) => ({
    id: ID,
    organization_id: ORG,
    organization_name: 'Demo Co',
    organization_deleted: false,
    surface: 'po_import_file',
    kind: 'text',
    size_bytes: 24,
    reason: 'upload_wrong_type',
    uploaded_by: UPLOADER,
    uploader_deleted: false,
    held_at: '2026-11-27T12:00:00.000Z',
    expires_at: '2026-12-27T12:00:00.000Z',
    state: 'held',
    closed_at: null,
    closed_by: null,
    closer_deleted: false,
    expired_why: null,
    releasable: true,
    busy: false,
    busy_action: null,
    purge_due: null,
    ...over,
  });
  const listAnswer = (items: unknown[], next: string | null = null) =>
    ok({
      refused: null,
      generated_at: '2026-11-28T12:00:00.000Z',
      state: 'held',
      items,
      next_cursor: next,
    });

  it('one page and the names of the people on it; no counts when not asked', async () => {
    answers.held_upload_list = [listAnswer([item()])];
    h.names.mockResolvedValueOnce([
      { id: UPLOADER, full_name: 'Pat Example', email: 'pat@example.test' },
    ]);
    const read = await readHeldUploads({ state: 'held', cursor: null, withCounts: false });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.view.counts).toBeNull();
    expect(read.view.page.items).toHaveLength(1);
    expect(read.view.names).toEqual({ [UPLOADER]: 'Pat Example' });
    expect(calls('held_upload_list')).toEqual([{ p_state: 'held', p_limit: 50, p_cursor: null }]);
    expect(calls('held_upload_counts')).toEqual([]);
  });

  it('a list the database refuses or cannot answer is ok: false, reported with a code only', async () => {
    answers.held_upload_list = [{ data: null, error: { code: '42501', message: 'x' } }];
    expect(await readHeldUploads({ state: 'held', cursor: null, withCounts: true })).toEqual({
      ok: false,
    });
    expect(h.report).toHaveBeenCalled();
  });

  it('a summary that cannot be read leaves the list standing, counts null', async () => {
    answers.held_upload_list = [listAnswer([])];
    answers.held_upload_counts = [{ data: null, error: { code: '57014', message: 'x' } }];
    const read = await readHeldUploads({ state: 'held', cursor: null, withCounts: true });
    expect(read).toMatchObject({ ok: true, view: { counts: null } });
  });

  it('a history not found is notFound', async () => {
    answers.held_upload_history = [
      ok({ refused: 'not_found', id: null, events: [], truncated: false }),
    ];
    expect(await readHeldUploadHistoryView(ID)).toEqual({ ok: false, notFound: true });
  });
});

describe('retention: the two-step purge (CONTRACT section 5)', () => {
  const purgeClaim = (claimed: Array<{ id: string; why?: string }>, more = false) =>
    ok({
      busy: false,
      claim_id: CLAIM,
      claimed: claimed.map((r) => ({ id: r.id, held_key: r.id, why: r.why ?? 'retention' })),
      more,
      claimed_at: '2026-11-28T12:00:00.000Z',
      refusal_rows_deleted: 0,
    });
  const confirmed = (n: number) => ok({ expired: n, refused: null, not_expired: 0 });

  beforeEach(() => {
    answers.held_upload_unheld = [ok({ refused: null, checked: 0, unheld: [] })];
  });

  it('confirms only what storage confirmed gone: deleted, and confirmed not there', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    held.put(a, CSV);
    held.put(b, CSV);
    answers.held_upload_purge_claim = [
      purgeClaim([{ id: a }, { id: b }, { id: c, why: 'organization_deleted' }]),
    ];
    answers.held_upload_purge_confirm = [confirmed(3)];
    const out = await runHeldUploadsRetention();
    expect(out).toMatchObject({
      ok: true,
      rounds: 1,
      claimed: 3,
      deleted: 3,
      expired: 3,
      partial: false,
      stop: null,
    });
    expect(held.objects.size).toBe(0);
    const [confirm] = calls('held_upload_purge_confirm');
    expect(confirm!.p_claim_id).toBe(CLAIM);
    expect([...(confirm!.p_ids as string[])].sort()).toEqual([a, b, c].sort());
    expect(calls('held_upload_purge_claim')).toEqual([{ p_limit: HELD_RETENTION_BATCH }]);
  });

  it('a delete storage does not answer confirms nothing; the claims lapse for a later run', async () => {
    const a = randomUUID();
    held.put(a, CSV);
    held.failNext.set('remove', 1);
    answers.held_upload_purge_claim = [purgeClaim([{ id: a }])];
    const out = await runHeldUploadsRetention();
    expect(calls('held_upload_purge_confirm')).toEqual([]);
    expect(out).toMatchObject({ partial: true, stop: 'storage', deleted: 0 });
    expect(held.objects.has(a)).toBe(true);
  });

  it('a key storage neither deleted nor confirms absent is not confirmed', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    held.put(a, CSV);
    answers.held_upload_purge_claim = [purgeClaim([{ id: a }, { id: b }])];
    answers.held_upload_purge_confirm = [confirmed(1)];
    // The confirming listing fails, so b's absence is not confirmed.
    held.failNext.set('list', 1);
    const out = await runHeldUploadsRetention();
    expect(calls('held_upload_purge_confirm')[0]!.p_ids).toEqual([a]);
    expect(out).toMatchObject({ partial: true, stop: 'storage' });
  });

  it('closes a whole batch of rows whose held copy is already missing, with no stop', async () => {
    const ids = Array.from({ length: 100 }, () => randomUUID());
    answers.held_upload_purge_claim = [purgeClaim(ids.map((id) => ({ id })))];
    answers.held_upload_purge_confirm = [confirmed(100)];
    const out = await runHeldUploadsRetention();
    expect(calls('held_upload_purge_confirm')[0]!.p_ids as string[]).toHaveLength(100);
    expect(out).toMatchObject({ deleted: 100, expired: 100, partial: false, stop: null });
  });

  it('the time budget ending mid-batch is a time_limit stop, not storage', async () => {
    const ids = Array.from({ length: 30 }, () => randomUUID());
    answers.held_upload_purge_claim = [purgeClaim(ids.map((id) => ({ id })))];
    answers.held_upload_purge_confirm = [confirmed(1)];
    const real = Date.now.bind(Date);
    const spy = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => real() + held.list.mock.calls.length * 40_000);
    try {
      const out = await runHeldUploadsRetention();
      expect(out).toMatchObject({ partial: true, stop: 'time_limit' });
    } finally {
      spy.mockRestore();
    }
  });

  it('a row whose key is not its id is never taken', async () => {
    const a = randomUUID();
    held.put(a, CSV);
    answers.held_upload_purge_claim = [
      ok({
        busy: false,
        claim_id: CLAIM,
        claimed: [{ id: a, held_key: 'elsewhere', why: 'retention' }],
        more: false,
      }),
    ];
    const out = await runHeldUploadsRetention();
    expect(out).toMatchObject({ claimed: 0 });
    expect(held.remove).not.toHaveBeenCalled();
  });

  it('busy once is tried again; twice stops the run as partial', async () => {
    vi.useFakeTimers();
    try {
      answers.held_upload_purge_claim = [ok({ busy: true, claimed: [], more: false })];
      const pending = runHeldUploadsRetention();
      await vi.runAllTimersAsync();
      const out = await pending;
      expect(calls('held_upload_purge_claim')).toHaveLength(2);
      expect(out).toMatchObject({ partial: true, stop: 'busy', rounds: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('another round only while the batch was full; at most the round limit, then partial', async () => {
    answers.held_upload_purge_claim = [() => purgeClaim([{ id: randomUUID() }], true)];
    answers.held_upload_purge_confirm = [confirmed(1)];
    const out = await runHeldUploadsRetention();
    expect(calls('held_upload_purge_claim')).toHaveLength(HELD_RETENTION_ROUNDS);
    expect(out).toMatchObject({
      rounds: HELD_RETENTION_ROUNDS,
      partial: true,
      stop: 'round_limit',
    });
  });

  it.each(['42883', 'PGRST202'])(
    'the functions missing (%s): ok false, missing, reported as a warning',
    async (code) => {
      answers.held_upload_purge_claim = [{ data: null, error: { code, message: 'not found' } }];
      const out = await runHeldUploadsRetention();
      expect(out).toMatchObject({ ok: false, missing: true, stop: 'missing' });
      expect(h.report.mock.calls[0]![1]).toMatchObject({
        level: 'warning',
        extra: { table: 'held_uploads', code },
      });
    },
  );

  it('any other failure is null, reported with counts only', async () => {
    answers.held_upload_purge_claim = [{ data: null, error: { code: '57014', message: 'x' } }];
    expect(await runHeldUploadsRetention()).toBeNull();
  });
});

describe('retention: the sweep of the held bucket (W1, W2)', () => {
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  beforeEach(() => {
    answers.held_upload_purge_claim = [
      ok({ busy: false, claim_id: null, claimed: [], more: false }),
    ];
  });

  it('skips young objects and folder entries, asks the rest, and deletes only what it asked and the database named', async () => {
    const stillHeld = randomUUID();
    const orphan = randomUUID();
    const young = randomUUID();
    held.put(stillHeld, CSV, minutesAgo(60));
    held.put(orphan, CSV, minutesAgo(60));
    held.put('stray-object', CSV, minutesAgo(60));
    held.put(young, CSV, minutesAgo(5));
    held.put('nested/inner', CSV, minutesAgo(60));
    answers.held_upload_unheld = [
      ok({ refused: null, checked: 3, unheld: [orphan, 'stray-object', 'never-asked'] }),
    ];
    const out = await runHeldUploadsRetention();
    const [asked] = calls('held_upload_unheld');
    expect([...(asked!.p_keys as string[])].sort()).toEqual(
      [orphan, stillHeld, 'stray-object'].sort(),
    );
    expect(held.objects.has(orphan)).toBe(false);
    expect(held.objects.has('stray-object')).toBe(false);
    expect(held.objects.has(stillHeld)).toBe(true);
    expect(held.objects.has(young)).toBe(true);
    expect(held.objects.has('nested/inner')).toBe(true);
    expect(out!.sweep).toEqual({
      pages: 1,
      listed: 5,
      folders: 1,
      young: 1,
      checked: 3,
      unheld: 2,
      deleted: 2,
    });
    // Listed in a stable order, from the start.
    expect(held.list.mock.calls[0]![1]).toMatchObject({
      offset: 0,
      sortBy: { column: 'name', order: 'asc' },
    });
    // The folder entry is reported (S7): one warning with the count, no name.
    const folderReports = h.report.mock.calls.filter((c) =>
      String((c[0] as Error).message).includes('folder entries'),
    );
    expect(folderReports).toHaveLength(1);
    expect(folderReports[0]![1]).toEqual({
      tag: 'cron.security-events-retention',
      level: 'warning',
      extra: { table: 'held_uploads', folders: 1 },
    });
    expect(JSON.stringify(folderReports)).not.toContain('nested');
  });

  it('no folder entry: no folder report', async () => {
    held.put(randomUUID(), CSV, minutesAgo(60));
    answers.held_upload_unheld = [ok({ refused: null, checked: 1, unheld: [] })];
    await runHeldUploadsRetention();
    expect(
      h.report.mock.calls.some((c) => String((c[0] as Error).message).includes('folder entries')),
    ).toBe(false);
  });

  it('lists every page with a moving offset before anything is deleted', async () => {
    for (let i = 0; i < HELD_SWEEP_PAGE_SIZE + 3; i += 1) {
      held.put(`k${String(i).padStart(5, '0')}`, Uint8Array.of(1), minutesAgo(60));
    }
    answers.held_upload_unheld = [
      ok({ refused: null, checked: HELD_SWEEP_PAGE_SIZE, unheld: ['k00000'] }),
      ok({ refused: null, checked: 3, unheld: ['k01001'] }),
    ];
    const out = await runHeldUploadsRetention();
    expect(held.list.mock.calls.map((c) => (c[1] as { offset: number }).offset)).toEqual([
      0,
      HELD_SWEEP_PAGE_SIZE,
    ]);
    const lastList = Math.max(...held.list.mock.invocationCallOrder.slice(0, 2));
    expect(held.remove.mock.invocationCallOrder.every((at) => at > lastList)).toBe(true);
    expect(out!.sweep).toMatchObject({ pages: 2, listed: HELD_SWEEP_PAGE_SIZE + 3, deleted: 2 });
    expect(held.objects.has('k00000')).toBe(false);
    expect(held.objects.has('k01001')).toBe(false);
  });

  it('a listing storage does not answer: nothing deleted, partial', async () => {
    held.put(randomUUID(), CSV, minutesAgo(60));
    held.failNext.set('list', 1);
    const out = await runHeldUploadsRetention();
    expect(calls('held_upload_unheld')).toEqual([]);
    expect(held.remove).not.toHaveBeenCalled();
    expect(out).toMatchObject({ partial: true, stop: 'storage' });
  });

  it('an unheld refusal is a failure, and nothing is deleted', async () => {
    held.put(randomUUID(), CSV, minutesAgo(60));
    answers.held_upload_unheld = [ok({ refused: 'too_many_keys', checked: 0, unheld: [] })];
    expect(await runHeldUploadsRetention()).toBeNull();
    expect(held.remove).not.toHaveBeenCalled();
  });
});
