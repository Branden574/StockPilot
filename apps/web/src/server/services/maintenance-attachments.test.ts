import { beforeEach, describe, expect, it, vi } from 'vitest';

// Per-file mocks — audit is side-effecting (writes via the admin client +
// reads request headers), so every service test stubs it and asserts on the
// call shape directly, matching maintenance-requests.test.ts (Task 8).
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
}));
// checkRateLimit hits the DB via an RPC on the admin client; stub it so
// mint tests run in isolation and can flip `allowed` per test.
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 60_000 })),
}));

// finalize()/remove()/viewPhotos() use the SERVICE-ROLE client (never
// ctx.supabase) for storage ops — remove/createSignedUrl are admin-only,
// matching order-attachments.ts and item-images.ts. The shared
// makeSupabaseStub()'s default storage.from() doesn't implement
// createSignedUploadUrl (po-imports.parse-suggest.test.ts's own comment: "the
// shared makeSupabaseStub doesn't implement it"), so the admin client is
// mocked directly here, same shape as item-images.test.ts.
const {
  createAdminClientMock,
  fetchObjectPrefixMock,
  adminRemoveMock,
  adminCreateSignedUrlsMock,
  adminDownloadMock,
  adminUploadMock,
} = vi.hoisted(() => ({
  createAdminClientMock: vi.fn(),
  fetchObjectPrefixMock: vi.fn(),
  adminRemoveMock: vi.fn(),
  // Minor 11 — viewPhotos batches via createSignedUrls(paths, ttl)
  // instead of one createSignedUrl call per row; the mock matches the real
  // storage-js shape: { data: {error,path,signedUrl}[], error }.
  adminCreateSignedUrlsMock: vi.fn(),
  // finalize() now also reads the WHOLE object when the range read did not
  // already hold it, and writes the metadata-free photo and its thumbnail
  // back over the upload (the privacy step; its real behaviour, with real
  // sharp and real GPS-tagged photos, is proven in
  // maintenance-attachments.metadata.test.ts).
  adminDownloadMock: vi.fn(),
  adminUploadMock: vi.fn(),
}));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: createAdminClientMock,
}));
// finalize() sniffs via a RANGE READ of the object's leading bytes
// (fetchObjectPrefix), not a full download(). The helper is the seam: its own
// suite (lib/storage-object-prefix.test.ts) proves the range/streaming
// behaviour against a stubbed fetch; here it is mocked so each test states
// the prefix bytes AND the full object size independently — which is exactly
// what lets the byte_size tests below prove the recorded size is the FULL
// size, never the prefix length.
vi.mock('@/lib/storage-object-prefix', () => ({
  fetchObjectPrefix: fetchObjectPrefixMock,
}));
// The metadata strip (lib/image-reencode.ts) is a seam here in the same way:
// these tests pin the gates and what gets recorded, with byte fixtures that
// are only as long as a sniff needs (not decodable photos), so the re-encode
// stands in as the identity: the "clean" photo is the bytes it was given, in
// the format they sniff as. Its own suite (lib/image-reencode.test.ts) and
// maintenance-attachments.metadata.test.ts run the REAL sharp on real photos.
vi.mock('@/lib/image-reencode', async () => {
  const { sniffImage, MIME_FOR_KIND } =
    await vi.importActual<typeof import('@/lib/image-signature')>('@/lib/image-signature');
  return {
    reencodeWithoutMetadata: vi.fn(async (bytes: Uint8Array, kind: 'jpeg' | 'png' | 'webp') => {
      const s = sniffImage(bytes);
      return {
        master: bytes,
        thumb: new Uint8Array([0x52, 0x49, 0x46, 0x46]),
        contentType: MIME_FOR_KIND[kind],
        width: s?.width ?? null,
        height: s?.height ?? null,
      };
    }),
  };
});

import { DEFAULT_MODULE_IDS, MAINTENANCE_MAX_PHOTOS, MAINTENANCE_MAX_PHOTO_BYTES, type ModuleId } from '@stockpilot/core';

import { checkRateLimit } from '@/lib/rate-limit';
import { recordSecurityEvent } from '@/server/security/events';
import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { audit } from './audit';
import { MaintenanceAttachmentsService } from './maintenance-attachments';
import { reportError } from '@/lib/error-reporter';
import { MAINTENANCE_PHOTO_ROWS_MAX } from '@/lib/maintenance-photo-paths';

// `maintenance_requests` is `defaultOnFor: []` (0314) so it is NOT part of
// DEFAULT_MODULE_IDS — every test that expects success must opt it in
// explicitly (landmine #22, mirrored from maintenance-requests.test.ts).
const ENABLED_MODULES = new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'maintenance_requests']);

/**
 * The caller's client answers `canned`, except the attachment INSERT: since
 * L40 finalize records the row with the service role, so a canned
 * `maintenance_request_attachments.insert` answers on the admin client
 * (`adminDb`), whose attachment reads ("is this upload recorded?") answer
 * nothing recorded.
 */
function build(
  canned: Parameters<typeof makeSupabaseStub>[0] = {},
  overrides: Parameters<typeof makeServiceContext>[1] = {},
) {
  const { 'maintenance_request_attachments.insert': insertAnswer, ...userCanned } = canned;
  const stub = makeSupabaseStub(userCanned);
  const adminDb = makeSupabaseStub({
    'maintenance_request_attachments.select': { data: [], error: null },
    ...(insertAnswer ? { 'maintenance_request_attachments.insert': insertAnswer } : {}),
  });
  createAdminClientMock.mockReturnValue({ from: adminDb.client.from, storage: adminStorage });
  const ctx = makeServiceContext(stub.client, { enabledModules: ENABLED_MODULES, ...overrides });
  return { stub, ctx, adminDb };
}

/** Override the CTX (user-authed) client's storage.from() to add
 *  createSignedUploadUrl — the mint path signs with the caller's own
 *  session (0315's org-prefix INSERT policy), never the admin client. */
function stubCtxUploadStorage(stub: ReturnType<typeof makeSupabaseStub>) {
  const createSignedUploadUrl = vi.fn(async (_path: string) => ({
    data: { signedUrl: 'https://mock/upload-signed', token: 'tok-abc' },
    error: null,
  }));
  stub.client.storage.from = vi.fn(() => ({ createSignedUploadUrl }));
  return { createSignedUploadUrl };
}

/** Real byte fixtures, independently built from image-signature.test.ts's —
 *  this suite must not silently pass just because that file's builders
 *  changed shape. */
function pngBytes(width = 2, height = 3): Uint8Array {
  const b = new Uint8Array(26);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
}
function jpegBytes(width = 4, height = 5): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff,
    width & 0xff, 0x01, 0x00,
  ]);
}
/** What fetchObjectPrefix resolves for a healthy object: the leading bytes
 *  plus the FULL size. Defaulting totalSize to the fixture's own length keeps
 *  the ordinary tests honest; the size-specific tests pass a larger literal
 *  to prove prefix length and recorded size are independent. */
function prefixFor(bytes: Uint8Array, totalSize = bytes.byteLength) {
  return { prefix: bytes, totalSize };
}

/** The service-role client's storage, built fresh in beforeEach. */
let adminStorage: { from: ReturnType<typeof vi.fn> };

const REQ_ID = '11111111-1111-4111-8111-111111111111';
const OPEN_REQUEST_ROW = { id: REQ_ID, requester_user_id: 'user-test', archived_at: null, cancelled_at: null };

/** A syntactically valid `crypto.randomUUID()`-shaped uuid — the strict
 *  finalize path validator (Critical 1a) now REQUIRES this exact shape
 *  between the request segment and the extension, so every finalize test
 *  that expects to reach the download/sniff/insert path must use one
 *  instead of an arbitrary short token like "abc". */
const UUID_1 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

beforeEach(() => {
  vi.clearAllMocks();
  fetchObjectPrefixMock.mockReset();
  adminRemoveMock.mockReset();
  adminCreateSignedUrlsMock.mockReset();
  adminDownloadMock.mockReset();
  adminUploadMock.mockReset();
  // finalize()'s first read with the service role: "is this upload already
  // recorded?" (every extension of its uuid). Nothing is, in these tests.
  const adminRows = makeSupabaseStub({
    'maintenance_request_attachments.select': { data: [], error: null },
  });
  adminStorage = {
    from: vi.fn(() => ({
      remove: adminRemoveMock,
      createSignedUrls: adminCreateSignedUrlsMock,
      download: adminDownloadMock,
      upload: adminUploadMock,
    })),
  };
  createAdminClientMock.mockReturnValue({
    from: adminRows.client.from,
    storage: adminStorage,
  });
  fetchObjectPrefixMock.mockResolvedValue(null);
  adminRemoveMock.mockResolvedValue({ data: null, error: null });
  // The object behind the range read a test states: its prefix, then filler
  // up to its full size (so the whole read is the object that was measured).
  adminDownloadMock.mockImplementation(async () => {
    const last = fetchObjectPrefixMock.mock.results.at(-1);
    const head = (last ? await last.value : null) as { prefix: Uint8Array; totalSize: number } | null;
    if (!head) return { data: null, error: { message: 'Object not found' } };
    const whole = new Uint8Array(head.totalSize);
    whole.set(head.prefix);
    return { data: { arrayBuffer: async () => whole.buffer }, error: null };
  });
  adminUploadMock.mockImplementation(async (path: string) => ({ data: { path }, error: null }));
  // Default: sign whatever paths were asked for, echoing each one back with
  // a stable stub URL — matches the real batch response shape (one entry
  // per requested path, keyed by `path`).
  adminCreateSignedUrlsMock.mockImplementation(async (paths: string[]) => ({
    data: paths.map((path) => ({ error: null, path, signedUrl: 'https://mock/view-signed' })),
    error: null,
  }));
});

describe('createUploadUrl (mint)', () => {
  it('verifies the parent request is visible + open BEFORE minting (chainArgs pin), mints org/request-prefixed paths, and rate-limits per user', async () => {
    const { stub, ctx } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
    });
    const { createSignedUploadUrl } = stubCtxUploadStorage(stub);

    const res = await new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, {
      fileExt: 'JPG',
      originalFilename: 'break-room.jpg',
    });

    // Parent-existence/ownership query happened, scoped to org + this request id.
    const selectArgs = stub.chainArgs.get('maintenance_requests.select')!;
    expect(selectArgs).toContainEqual(['organization_id', ctx.organizationId]);
    expect(selectArgs).toContainEqual(['id', REQ_ID]);

    // Paths follow the 0315 documented scheme exactly:
    // {organization_id}/{maintenance_request_id}/{uuid}.{ext} and -thumb.webp.
    expect(res.path).toMatch(new RegExp(`^${ctx.organizationId}/${REQ_ID}/[0-9a-f-]+\\.jpg$`));
    expect(res.thumbPath).toMatch(new RegExp(`^${ctx.organizationId}/${REQ_ID}/[0-9a-f-]+-thumb\\.webp$`));
    expect(res.signedUrl).toBe('https://mock/upload-signed');
    expect(res.token).toBe('tok-abc');
    expect(res.thumbSignedUrl).toBe('https://mock/upload-signed');
    expect(res.thumbToken).toBe('tok-abc');

    // Both signed-upload calls went out (master then thumb — Promise.all
    // starts them in array order).
    expect(createSignedUploadUrl).toHaveBeenCalledTimes(2);
    expect(createSignedUploadUrl.mock.calls[0]![0]).toBe(res.path);
    expect(createSignedUploadUrl.mock.calls[1]![0]).toBe(res.thumbPath);

    // Literal-pin the rate-limit key/limit/window/mode contract (test-tautology
    // rule — assert the literal values, not a re-derivation of them).
    expect(checkRateLimit).toHaveBeenCalledWith('maintenance:upload:user-test', 60, 3600000, 'closed');
  });

  it('MUTATION GUARD — count cap: rejects a request that already has MAINTENANCE_MAX_PHOTOS attachments', async () => {
    const { ctx } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null, count: MAINTENANCE_MAX_PHOTOS },
    });
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('rejects extensions outside jpg/jpeg/png/webp — HEIC must be transcoded client-side', async () => {
    const { ctx } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'heic', originalFilename: 'x.heic' }),
    ).rejects.toMatchObject({ code: 'validation_error' });
  });

  it('MUTATION GUARD — ownership: a caller who is neither the requester nor a manage-holder is rejected, even though the request is open and every other check would pass', async () => {
    const { ctx } = build(
      {
        // Requester is someone else — this caller ('user-test') did not file it.
        'maintenance_requests.select': {
          data: { id: REQ_ID, requester_user_id: 'someone-else', archived_at: null, cancelled_at: null },
          error: null,
        },
        'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
      },
      // 'staff' has submit but not manage (0314 role_default_permissions).
      { role: 'staff' },
    );
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('a manage-holder may mint for a request they did not file', async () => {
    const { stub, ctx } = build(
      {
        'maintenance_requests.select': {
          data: { id: REQ_ID, requester_user_id: 'someone-else', archived_at: null, cancelled_at: null },
          error: null,
        },
        'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
      },
      { role: 'admin' }, // admin holds maintenance_requests:manage by default (0314)
    );
    stubCtxUploadStorage(stub);
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).resolves.toMatchObject({ path: expect.any(String) });
  });

  it('rejects once the request is closed (archived) — unconditional, matches 0314 RLS which gates the write on archived_at/cancelled_at regardless of role', async () => {
    const { ctx } = build(
      {
        'maintenance_requests.select': {
          data: { id: REQ_ID, requester_user_id: 'user-test', archived_at: '2026-08-01T00:00:00Z', cancelled_at: null },
          error: null,
        },
      },
      { role: 'admin' },
    );
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('migration 0317 — rejects once the request is resolved, with the SAME literal message archived_at/cancelled_at produce (assertParentOwnedAndOpen mirrors the 0317 attachments INSERT/DELETE RLS predicate, which also gates on resolved_at)', async () => {
    const { ctx } = build(
      {
        'maintenance_requests.select': {
          data: { id: REQ_ID, requester_user_id: 'user-test', archived_at: null, cancelled_at: null, resolved_at: '2026-08-05T00:00:00Z' },
          error: null,
        },
      },
      { role: 'admin' },
    );
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({
      code: 'conflict',
      message: 'This request is closed; photos can no longer change.',
    });
  });

  describe('kind (migration 0317/spec §2.2)', () => {
    it('default (no kind supplied): the cap count query is scoped by .eq(\'kind\', \'requester\') — chainArgs-pinned — and the mint path is otherwise unchanged', async () => {
      const { stub, ctx } = build({
        'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
        'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
      });
      stubCtxUploadStorage(stub);

      const res = await new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, {
        fileExt: 'jpg',
        originalFilename: 'x.jpg',
      });

      expect(res.path).toEqual(expect.any(String));
      const countArgs = stub.chainArgs.get('maintenance_request_attachments.select')!;
      expect(countArgs).toContainEqual(['kind', 'requester']);
    });

    it('kind=\'resolution\' without manage is forbidden; a manage-holder succeeds, and the cap count query is scoped by .eq(\'kind\', \'resolution\')', async () => {
      const { ctx: staffCtx } = build(
        { 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } },
        { role: 'staff' }, // staff holds submit but not manage (0314)
      );
      await expect(
        new MaintenanceAttachmentsService(staffCtx).createUploadUrl(REQ_ID, {
          fileExt: 'jpg',
          originalFilename: 'x.jpg',
          kind: 'resolution',
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });

      const { stub, ctx: managerCtx } = build(
        {
          'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
          'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
        },
        { role: 'admin' }, // admin holds maintenance_requests:manage by default (0314)
      );
      stubCtxUploadStorage(stub);
      await expect(
        new MaintenanceAttachmentsService(managerCtx).createUploadUrl(REQ_ID, {
          fileExt: 'jpg',
          originalFilename: 'x.jpg',
          kind: 'resolution',
        }),
      ).resolves.toMatchObject({ path: expect.any(String) });
      const countArgs = stub.chainArgs.get('maintenance_request_attachments.select')!;
      expect(countArgs).toContainEqual(['kind', 'resolution']);
    });

    it('per-kind caps: 8 canned \'requester\' rows do NOT block a \'resolution\' mint — stated honestly, the count itself is canned (the mock replays whatever count the test hands it regardless of filters), so what this actually pins is the .eq(\'kind\', \'resolution\') call on the count query PLUS the JS branch that reads that count against the cap, not a real per-kind DB count', async () => {
      const { stub, ctx } = build(
        {
          'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
          // Canned as if 8 'requester' rows already exist — a real per-kind
          // COUNT for 'resolution' would be 0, which is what the mint call
          // below is really exercising via the .eq('kind','resolution') pin.
          'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
        },
        { role: 'admin' },
      );
      stubCtxUploadStorage(stub);
      await expect(
        new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, {
          fileExt: 'jpg',
          originalFilename: 'x.jpg',
          kind: 'resolution',
        }),
      ).resolves.toMatchObject({ path: expect.any(String) });
      const countArgs = stub.chainArgs.get('maintenance_request_attachments.select')!;
      expect(countArgs).toContainEqual(['kind', 'resolution']);
      expect(countArgs).not.toContainEqual(['kind', 'requester']);
    });

    it('an invalid kind literal (\'proof\') is rejected with validation_error, LITERAL-pinned against the requester/resolution allow-list', async () => {
      const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
      await expect(
        new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, {
          fileExt: 'jpg',
          originalFilename: 'x.jpg',
          kind: 'proof' as unknown as 'requester' | 'resolution',
        }),
      ).rejects.toMatchObject({
        code: 'validation_error',
        message: 'Invalid photo kind. Must be one of: requester, resolution.',
      });
    });
  });

  it('not_found when the parent request does not exist in this org — and never mints an upload URL', async () => {
    const { stub, ctx } = build({
      'maintenance_requests.select': { data: null, error: null },
    });
    const { createSignedUploadUrl } = stubCtxUploadStorage(stub);
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it('rejects when the per-user rate limit is exceeded', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 61, resetAt: Date.now() + 1000 });
    const { ctx } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('MUTATION GUARD — module gate: rejects when maintenance_requests is disabled for the org (landmine #22 — ctxWithout pattern)', async () => {
    const { ctx } = build({}, { enabledModules: new Set<ModuleId>(DEFAULT_MODULE_IDS) });
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'module_disabled' });
  });

  it('rejects without the submit permission (MFA/permission floor, mirrors Task 8 create())', async () => {
    const { ctx } = build({}, { permissions: new Set([]) });
    await expect(
      new MaintenanceAttachmentsService(ctx).createUploadUrl(REQ_ID, { fileExt: 'jpg', originalFilename: 'x.jpg' }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});

// L40: finalize recorded the row through the caller's client, and the 0317
// INSERT policy that allowed it also let a requester insert a row directly,
// skipping the byte checks and the metadata strip. finalize now records the
// row with the service role, after restating every check that policy made
// (uploaded_by is the caller, module on, kind allowed, request open, the
// requester or a manager), so the policy can be dropped later.
describe('finalize records the row with the service role (L40)', () => {
  it('writes the row through the admin client; the caller\'s client inserts nothing', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { stub, ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
    });

    await new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
      path: `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`,
      originalFilename: 'x.png',
      declaredMime: 'image/png',
    });

    expect(stub.chainsAll.get('maintenance_request_attachments.insert')).toBeUndefined();
    const insert = adminDb.chainArgs.get('maintenance_request_attachments.insert')![0]![0] as Record<
      string,
      unknown
    >;
    expect(insert.uploaded_by).toBe(ctx.userId);
    expect(insert.organization_id).toBe(ctx.organizationId);
  });

  it('checks the request again just before the row: one closed while the photo was processed records nothing', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    let reads = 0;
    const { ctx, adminDb } = build({
      'maintenance_requests.select': () => {
        reads += 1;
        return reads === 1
          ? { data: OPEN_REQUEST_ROW, error: null }
          : { data: { ...OPEN_REQUEST_ROW, resolved_at: '2026-10-05T00:00:00Z' }, error: null };
      },
      'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'x.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(reads).toBe(2);
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
    // The upload is cleaned up like any refusal.
    expect(adminRemoveMock).toHaveBeenCalledWith([path, `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`]);
  });

  it('refuses with the module off before reading anything, and records nothing', async () => {
    const { ctx, adminDb } = build(
      { 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } },
      { enabledModules: new Set<ModuleId>(DEFAULT_MODULE_IDS) },
    );
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`,
        originalFilename: 'x.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toThrow();
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });
});

describe('finalize', () => {
  it('range-reads the object, sniffs REAL bytes, and inserts a row whose mime_type/byte_size/width/height come from the SNIFF, never the client', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
    });

    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    // CRITICAL 1c: thumbPath is not a finalize() input at all anymore — the
    // service derives it from `path`, same directory, `-thumb.webp` suffix.
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;
    const res = await new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
      path,
      originalFilename: 'break-room.png',
      declaredMime: 'image/png',
    });

    expect(res).toEqual({ id: 'att-1', width: 2, height: 3 });
    expect(fetchObjectPrefixMock).toHaveBeenCalledWith(expect.anything(), path);

    const insert = adminDb.chainArgs.get('maintenance_request_attachments.insert')![0]![0] as Record<string, unknown>;
    expect(insert.mime_type).toBe('image/png');
    expect(insert.byte_size).toBe(bytes.byteLength);
    expect(insert.width).toBe(2);
    expect(insert.height).toBe(3);
    expect(insert.storage_path).toBe(path);
    expect(insert.thumbnail_path).toBe(derivedThumbPath);
    expect(insert.organization_id).toBe(ctx.organizationId);
    expect(insert.maintenance_request_id).toBe(REQ_ID);
    expect(insert.uploaded_by).toBe(ctx.userId);
    // Important 7 — safe_filename comes from sanitizeFilenameSegment, never
    // the raw original_filename verbatim.
    expect(insert.safe_filename).toBe('break-room-png');

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'maintenance_request.attachment_added', entityId: REQ_ID }),
      ctx,
    );
  });

  it('range-read size fidelity — the recorded byte_size is the FULL object size (10240), never the 4096-byte sniffed prefix', async () => {
    // A 4096-byte prefix (the exact amount the range read returns for a
    // large object) whose leading bytes are a genuine png, backed by a
    // 10240-byte object. Both values literal-pinned: an implementation that
    // recorded the prefix length would write 4096 here and fail.
    const prefix = new Uint8Array(4096);
    prefix.set(pngBytes(2, 3));
    fetchObjectPrefixMock.mockResolvedValue({ prefix, totalSize: 10240 });
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

    await new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
      path,
      originalFilename: 'big-but-legit.png',
      declaredMime: 'image/png',
    });

    const insert = adminDb.chainArgs.get('maintenance_request_attachments.insert')![0]![0] as Record<string, unknown>;
    expect(insert.byte_size).toBe(10240);
    expect(insert.byte_size).not.toBe(4096);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ extra: expect.objectContaining({ byte_size: 10240 }) }),
      ctx,
    );
  });

  it('prefix-only sniff still rejects a spoofed extension — 4096 bytes of non-image content in front of a large object is deleted, never recorded', async () => {
    // The attack the range read must not weaken: an HTML payload named
    // .png whose lying content-type got it past the bucket pin. Only the
    // prefix is read now, so the refusal has to hold on the prefix ALONE —
    // pinned with a full 4096-byte non-image prefix and a much larger
    // claimed object behind it.
    const prefix = new Uint8Array(4096).fill(0x20);
    prefix.set(new TextEncoder().encode('<html><script>alert(1)</script>'));
    fetchObjectPrefixMock.mockResolvedValue({ prefix, totalSize: 5 * 1024 * 1024 });
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'spoofed.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });

    expect(adminRemoveMock).toHaveBeenCalledWith([path, derivedThumbPath]);
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('Important 7 — safe_filename is sanitized: a path-traversal-shaped original_filename never reaches the insert verbatim', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

    await new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
      path,
      originalFilename: '../../etc/passwd.jpg',
      declaredMime: 'image/png',
    });

    const insert = adminDb.chainArgs.get('maintenance_request_attachments.insert')![0]![0] as Record<string, unknown>;
    expect(insert.original_filename).toBe('../../etc/passwd.jpg');
    expect(insert.safe_filename).toBe('etc-passwd-jpg');
  });

  it('MUTATION GUARD — REJECTS a body whose magic bytes are not an image (photo test 6): deletes the uploaded object and throws validation_error invalid_image, writing NO row', async () => {
    const bytes = new TextEncoder().encode('<html><script>alert(1)</script>');
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'fake.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });

    // Storage-delete-on-reject, pinned via call recording (both master + the
    // derived thumb).
    expect(adminRemoveMock).toHaveBeenCalledWith([path, derivedThumbPath]);
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('rejects a declaredMime mismatch (JPEG bytes + image/png declared) — the sniff itself still correctly detects jpeg (bytes win over the lying declaration), but finalize refuses the inconsistency and deletes the object', async () => {
    const bytes = jpegBytes(10, 20);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'renamed.png', // a real JPEG, renamed .png
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });

    expect(adminRemoveMock).toHaveBeenCalledWith([path, derivedThumbPath]);
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('MUTATION GUARD — oversize: rejects an object larger than MAINTENANCE_MAX_PHOTO_BYTES and deletes it. The prefix is a perfectly VALID png — only totalSize is over — so this pins the size gate to the FULL object size, which a prefix-length gate would wave through', async () => {
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(pngBytes(2, 3), MAINTENANCE_MAX_PHOTO_BYTES + 1));
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'big.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });
    expect(adminRemoveMock).toHaveBeenCalledWith([path, derivedThumbPath]);
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  // ── CRITICAL 1/2 — path-traversal past the org/bucket boundary ───────────
  // The old guard was `args.path.startsWith(prefix)`. @supabase/storage-js
  // interpolates `path` straight into a fetch() URL; the WHATWG URL parser
  // strips `..`/`%2e%2e` segments BEFORE the request leaves Node, so a path
  // like `org/req/../../victim-org/victim-req/photo.png` passed startsWith,
  // downloaded with the SERVICE-ROLE client (bypassing RLS), and was then
  // stored and signed. Each test below pins ONE independent dimension of the
  // fix, so a regression in any single dimension fails its own test instead
  // of hiding behind a compound assertion (the original test varied org AND
  // request together, which let two separate mutations both survive).

  it('MUTATION GUARD (r2) — a path whose org segment is a DIFFERENT (validly-shaped) org than ctx.organizationId is forbidden, even though the request segment and uuid.ext are perfectly well-formed', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `other-org/${REQ_ID}/${UUID_1}.jpg`,
        originalFilename: 'x.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    expect(adminRemoveMock).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD (r7) — a path whose request segment is a DIFFERENT (validly-shaped) request than the one being finalized against is forbidden, even though the org segment and uuid.ext are perfectly well-formed', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
    const otherReqId = '22222222-2222-4222-8222-222222222222';
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${otherReqId}/${UUID_1}.jpg`,
        originalFilename: 'x.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    expect(adminRemoveMock).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD — a literal ".." traversal segment is rejected BEFORE any storage call (the proven exploit)', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${REQ_ID}/../../victim-org/victim-req/${UUID_1}.jpg`,
        originalFilename: 'x.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    expect(adminRemoveMock).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD — a %2e%2e-encoded traversal segment is rejected (this is the variant that escapes the BUCKET entirely once Storage decodes it server-side, e.g. into item-images)', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${REQ_ID}/%2e%2e/%2e%2e/item-images/some-org/some-item/cover.jpg`,
        originalFilename: 'x.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    expect(adminRemoveMock).not.toHaveBeenCalled();
  });

  it('rejects a path with the right org/request prefix but a non-uuid filename (strict shape, not just a prefix match)', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${REQ_ID}/not-a-uuid.jpg`,
        originalFilename: 'x.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD — cap re-check: rejects finalize once the request already holds MAINTENANCE_MAX_PHOTOS attachments, and rolls back the uploaded object (Important 3 — a mint-time count check alone is bypassable: 0315 lets any accepted org member PUT directly to storage, and mint itself can be called MAINTENANCE_MAX_PHOTOS times concurrently before any of them finalizes)', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null, count: MAINTENANCE_MAX_PHOTOS },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'x.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(adminRemoveMock).toHaveBeenCalledWith([path, derivedThumbPath]);
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('MUTATION GUARD (data-loss guard) — 23505 duplicate storage_path: throws conflict without removing storage (the winning row still references it), never deletes the object', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
      'maintenance_request_attachments.insert': {
        data: null,
        error: { code: '23505', message: 'duplicate key value violates unique constraint "maintenance_request_attachments_org_path_uniq"' },
      },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'duplicate.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({
      code: 'conflict',
      message: 'This photo was already recorded.',
      // The marker a phone reads to treat a repeated finalize as saved.
      details: { reason: 'already_recorded' },
    });

    // Critical: adminRemove must NOT be called. The storage object still
    // belongs to whichever insert won the race — deleting it would be
    // data-loss if the other insert finalized and the row now references this
    // path.
    expect(adminRemoveMock).not.toHaveBeenCalled();
  });

  it('never writes a row when the object was never actually uploaded (the prefix read fails) — no phantom rows', async () => {
    fetchObjectPrefixMock.mockResolvedValue(null);
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.jpg`;
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'ghost.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('storage that does not answer in time is the same answer, with nothing removed or recorded (lab walk 5, F2)', async () => {
    fetchObjectPrefixMock.mockResolvedValue({ timedOut: true });
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.jpg`;
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'slow.jpg',
        declaredMime: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });
    expect(adminRemoveMock).not.toHaveBeenCalled();
    expect(vi.mocked(recordSecurityEvent)).not.toHaveBeenCalled();
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('an empty object is refused from its size before the check: removed, no event (lab walk 5, F1)', async () => {
    fetchObjectPrefixMock.mockResolvedValue({ prefix: new Uint8Array(0), totalSize: 0 });
    const { ctx, adminDb } = build({
      'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
    });
    const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;
    const derivedThumbPath = `${ctx.organizationId}/${REQ_ID}/${UUID_1}-thumb.webp`;
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'empty.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'invalid_image' });
    expect(adminRemoveMock).toHaveBeenCalledWith([path, derivedThumbPath]);
    expect(vi.mocked(recordSecurityEvent)).not.toHaveBeenCalled();
    expect(adminDb.chainArgs.has('maintenance_request_attachments.insert')).toBe(false);
  });

  it('enforces the same ownership gate as mint — a non-owner/non-manage caller cannot finalize onto someone else\'s request', async () => {
    const bytes = pngBytes(2, 3);
    fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
    const { ctx } = build(
      {
        'maintenance_requests.select': {
          data: { id: REQ_ID, requester_user_id: 'someone-else', archived_at: null, cancelled_at: null },
          error: null,
        },
      },
      { role: 'staff' },
    );
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`,
        originalFilename: 'x.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
  });

  it('rejects finalize on a closed request', async () => {
    const { ctx } = build({
      'maintenance_requests.select': {
        data: { id: REQ_ID, requester_user_id: 'user-test', archived_at: null, cancelled_at: '2026-08-01T00:00:00Z' },
        error: null,
      },
    });
    await expect(
      new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path: `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`,
        originalFilename: 'x.png',
        declaredMime: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
  });

  describe('kind (migration 0317/spec §2.2)', () => {
    it('records kind on the INSERT payload — chainArgs pin on the insert object — defaulting to \'requester\' when omitted', async () => {
      const bytes = pngBytes(2, 3);
      fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
      const { ctx, adminDb } = build({
        'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
        'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
      });
      const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

      await new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'break-room.png',
        declaredMime: 'image/png',
      });

      const insert = adminDb.chainArgs.get('maintenance_request_attachments.insert')![0]![0] as Record<string, unknown>;
      expect(insert.kind).toBe('requester');
    });

    it('kind=\'resolution\' lands on the INSERT payload verbatim for a manage-holder, and the live cap re-check is scoped by .eq(\'kind\', \'resolution\')', async () => {
      const bytes = pngBytes(2, 3);
      fetchObjectPrefixMock.mockResolvedValue(prefixFor(bytes));
      const { stub, ctx, adminDb } = build(
        {
          'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null },
          'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
          'maintenance_request_attachments.insert': { data: { id: 'att-1' }, error: null },
        },
        { role: 'admin' }, // admin holds maintenance_requests:manage by default (0314)
      );
      const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

      await new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
        path,
        originalFilename: 'proof.png',
        declaredMime: 'image/png',
        kind: 'resolution',
      });

      const insert = adminDb.chainArgs.get('maintenance_request_attachments.insert')![0]![0] as Record<string, unknown>;
      expect(insert.kind).toBe('resolution');
      const capArgs = stub.chainArgs.get('maintenance_request_attachments.select')!;
      expect(capArgs).toContainEqual(['kind', 'resolution']);
    });

    it('MUTATION GUARD (T3-M1) — finalize kind=\'resolution\' without manage is forbidden BEFORE any storage download: no storage call ever happens (chains prove it), never mind a written row', async () => {
      const { ctx } = build(
        { 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } },
        { role: 'staff' }, // staff holds submit but not manage (0314)
      );
      const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

      await expect(
        new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
          path,
          originalFilename: 'proof.png',
          declaredMime: 'image/png',
          kind: 'resolution',
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    });

    it('an invalid kind literal (\'proof\') is rejected with validation_error BEFORE any storage download, LITERAL-pinned against the requester/resolution allow-list', async () => {
      const { ctx } = build({ 'maintenance_requests.select': { data: OPEN_REQUEST_ROW, error: null } });
      const path = `${ctx.organizationId}/${REQ_ID}/${UUID_1}.png`;

      await expect(
        new MaintenanceAttachmentsService(ctx).finalize(REQ_ID, {
          path,
          originalFilename: 'x.png',
          declaredMime: 'image/png',
          kind: 'proof' as unknown as 'requester' | 'resolution',
        }),
      ).rejects.toMatchObject({
        code: 'validation_error',
        message: 'Invalid photo kind. Must be one of: requester, resolution.',
      });
      expect(fetchObjectPrefixMock).not.toHaveBeenCalled();
    });
  });
});

// Photo paths as finalize records them: {org}/{request}/{uuid}.{ext}, and the
// thumbnail beside its photo.
const PHOTO_DIR = `org-test/${REQ_ID}`;
const PHOTO_A = `${PHOTO_DIR}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg`;
const PHOTO_A_THUMB = `${PHOTO_DIR}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa-thumb.webp`;
const PHOTO_B = `${PHOTO_DIR}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.jpg`;
const PHOTO_C = `${PHOTO_DIR}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.jpg`;
// A request whose id has letters, and a photo of it.
const LETTER_REQ = 'abcdefab-1111-4111-8111-111111111111';
const LETTER_PHOTO = `org-test/${LETTER_REQ}/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.jpg`;
const LETTER_THUMB = `org-test/${LETTER_REQ}/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee-thumb.webp`;

describe('remove', () => {
  it('deletes the row (row-confirmed) + both storage objects, then audits', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: PHOTO_A_THUMB },
        error: null,
      },
      'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
    });

    await new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1');

    expect(adminRemoveMock).toHaveBeenCalledWith([PHOTO_A, PHOTO_A_THUMB]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'maintenance_request.attachment_removed', entityId: REQ_ID }),
      ctx,
    );
  });

  it('MUTATION GUARD — NO fail-open: when the DELETE affects zero rows (RLS refused it), throws conflict and never removes storage or audits (row-confirm before every write/audit)', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null },
        error: null,
      },
      // Pre-read found the row, but the delete itself affects 0 rows —
      // e.g. the request closed between the read and the write.
      'maintenance_request_attachments.delete': { data: null, error: null },
    });

    await expect(new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1')).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(adminRemoveMock).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('Minor 12 — when DELETE affects zero rows due to a closed request (archived_at or cancelled_at set), uses the same specific message as the ownership gate', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null },
        error: null,
      },
      // Pre-read found the row, but delete affects zero rows.
      'maintenance_request_attachments.delete': { data: null, error: null },
      // Parent request is archived — the cause of the RLS refusal.
      'maintenance_requests.select': {
        data: { id: REQ_ID, archived_at: '2026-08-01T00:00:00Z', cancelled_at: null },
        error: null,
      },
    });

    await expect(new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1')).rejects.toMatchObject({
      code: 'conflict',
      message: 'This request is closed; photos can no longer change.',
    });
    expect(adminRemoveMock).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('M2 fix wave — when DELETE affects zero rows due to a RESOLVED request (resolved_at set, archived_at/cancelled_at both null), uses the SAME specific closed-request message rather than the generic catch-all', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null },
        error: null,
      },
      // Pre-read found the row, but delete affects zero rows.
      'maintenance_request_attachments.delete': { data: null, error: null },
      // Parent request is RESOLVED (not archived/cancelled) — the cause of
      // the RLS refusal this test pins.
      'maintenance_requests.select': {
        data: { id: REQ_ID, archived_at: null, cancelled_at: null, resolved_at: '2026-08-05T00:00:00Z' },
        error: null,
      },
    });

    await expect(new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1')).rejects.toMatchObject({
      code: 'conflict',
      message: 'This request is closed; photos can no longer change.',
    });
    expect(adminRemoveMock).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('not_found when the attachment does not exist in this org/request', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': { data: null, error: null },
    });
    await expect(new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'missing')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(adminRemoveMock).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD (r14) — requires maintenance_requests:submit before touching the row: a caller without it is rejected BEFORE any read, storage removal, or audit', async () => {
    const { stub, ctx } = build(
      {
        'maintenance_request_attachments.select': {
          data: { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null },
          error: null,
        },
        'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
      },
      { permissions: new Set([]) },
    );
    await expect(new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1')).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(stub.fromCalls).not.toContain('maintenance_request_attachments');
    expect(adminRemoveMock).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  // B104: who may remove a photo. The delete policy (0317) also admits a
  // manager by role whatever maintenance_requests:manage says, so a manager
  // whose manage permission is switched off could remove another member's
  // photos, and once the database refuses that delete (docket S47's photo
  // guard, 42501) remove() would answer it as internal_error (500). The rule
  // is the one edits and uploads already apply: the request's requester or a
  // manage holder, anyone else 'Not your request.', before anything is deleted.
  describe('who may remove (B104): the requester or a manage holder', () => {
    /** The manager defaults (submit, read_all, manage) with manage switched off. */
    const MANAGE_OFF_MANAGER = {
      role: 'manager' as const,
      permissions: new Set(['maintenance_requests:submit', 'maintenance_requests:read_all']),
    };

    function arrange(
      requesterUserId: string | null,
      overrides: Parameters<typeof build>[1],
      { photoOnRequest = true }: { photoOnRequest?: boolean } = {},
    ) {
      return build(
        {
          'maintenance_request_attachments.select': {
            data: photoOnRequest
              ? {
                  id: 'att-1',
                  storage_path: PHOTO_A,
                  thumbnail_path: PHOTO_A_THUMB,
                }
              : null,
            error: null,
          },
          // The delete answers as the policy does today: its role arm lets a
          // manager through.
          'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
          // The request answers only a read whose filters match it, so a
          // requester read keyed by the photo's id instead of the request's
          // finds no requester, as it would in the database.
          'maintenance_requests.select': servedLikePostgrest([
            {
              id: REQ_ID,
              organization_id: 'org-test',
              requester_user_id: requesterUserId,
              archived_at: null,
              cancelled_at: null,
              resolved_at: null,
            },
          ]),
        },
        overrides,
      );
    }

    /** The one requester read remove() makes for a caller without manage:
     *  requester_user_id of THIS request, in the caller's organization (the
     *  mint test above pins the same filters for uploads). */
    function expectRequesterReadOfThisRequest(
      stub: ReturnType<typeof build>['stub'],
      ctx: ReturnType<typeof build>['ctx'],
    ) {
      const reads = stub.chainArgsAll.get('maintenance_requests.select');
      expect(reads).toHaveLength(1);
      expect(reads![0]).toEqual([
        ['requester_user_id'],
        ['organization_id', ctx.organizationId],
        ['id', REQ_ID],
      ]);
    }

    it.each([
      ['another member', 'someone-else'],
      // A deleted account leaves requester_user_id null (0314 ON DELETE SET
      // NULL): a missing requester is never the caller.
      ['a member whose account was deleted', null],
    ])(
      'a manager whose manage permission is switched off is refused on a request filed by %s, before any delete, storage removal or audit',
      async (_who, requesterUserId) => {
        const { stub, ctx } = arrange(requesterUserId, MANAGE_OFF_MANAGER);

        await expect(
          new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1'),
        ).rejects.toMatchObject({
          code: 'forbidden',
          message: 'Not your request.',
        });
        expect(stub.chainsAll.get('maintenance_request_attachments.delete')).toBeUndefined();
        expect(adminRemoveMock).not.toHaveBeenCalled();
        expect(audit).not.toHaveBeenCalled();
      },
    );

    it('a failed read of the requester refuses (internal_error) and deletes nothing', async () => {
      const { stub, ctx } = build(
        {
          'maintenance_request_attachments.select': {
            data: { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null },
            error: null,
          },
          'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
          'maintenance_requests.select': { data: null, error: { message: 'connection reset' } },
        },
        MANAGE_OFF_MANAGER,
      );

      await expect(
        new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1'),
      ).rejects.toMatchObject({
        code: 'internal_error',
      });
      expect(stub.chainsAll.get('maintenance_request_attachments.delete')).toBeUndefined();
      expect(adminRemoveMock).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    });

    function expectPhotoRemoved(
      stub: ReturnType<typeof build>['stub'],
      ctx: ReturnType<typeof build>['ctx'],
    ) {
      expect(stub.chainsAll.get('maintenance_request_attachments.delete')).toHaveLength(1);
      expect(adminRemoveMock).toHaveBeenCalledWith([
        PHOTO_A,
        PHOTO_A_THUMB,
      ]);
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'maintenance_request.attachment_removed',
          entityId: REQ_ID,
        }),
        ctx,
      );
    }

    it.each([
      ['the requester (staff: submit only)', { role: 'staff' as const }],
      [
        'a manager whose manage permission is switched off, on their own request',
        MANAGE_OFF_MANAGER,
      ],
    ])(
      '%s still removes the photo, after reading the requester of this request in this organization',
      async (_who, overrides) => {
        const { stub, ctx } = arrange('user-test', overrides);

        await new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1');

        expectRequesterReadOfThisRequest(stub, ctx);
        expectPhotoRemoved(stub, ctx);
      },
    );

    it('a manage holder removes the photo of a request they did not file without reading its requester, so a failed read cannot refuse them', async () => {
      const { stub, ctx } = build(
        {
          'maintenance_request_attachments.select': {
            data: {
              id: 'att-1',
              storage_path: PHOTO_A,
              thumbnail_path: PHOTO_A_THUMB,
            },
            error: null,
          },
          'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
          // Were the requester read for them, this answer would refuse the remove.
          'maintenance_requests.select': { data: null, error: { message: 'connection reset' } },
        },
        { role: 'manager' },
      );

      await new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1');

      expect(stub.chainsAll.get('maintenance_requests.select')).toBeUndefined();
      expectPhotoRemoved(stub, ctx);
    });

    it('a caller without manage gets 404 "Photo not found" for a photo that is not on the request, before its requester is read', async () => {
      const { stub, ctx } = arrange('someone-else', MANAGE_OFF_MANAGER, { photoOnRequest: false });

      await expect(
        new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1'),
      ).rejects.toMatchObject({
        code: 'not_found',
        message: 'Photo not found',
      });
      expect(stub.chainsAll.get('maintenance_requests.select')).toBeUndefined();
      expect(stub.chainsAll.get('maintenance_request_attachments.delete')).toBeUndefined();
      expect(adminRemoveMock).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    });
  });

  // Photo paths are checked against the request's own folder before they are
  // deleted from storage. The row itself is always deleted.
  describe('photo paths are checked against the request\'s own folder before they are deleted', () => {
    const OTHER = `org-test/22222222-2222-4222-8222-222222222222/dddddddd-dddd-4ddd-8ddd-dddddddddddd`;
    const removeRow = async (storage_path: string, thumbnail_path: string | null) => {
      const { ctx, stub } = build({
        'maintenance_request_attachments.select': {
          data: { id: 'att-1', storage_path, thumbnail_path },
          error: null,
        },
        'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
      });
      vi.mocked(reportError).mockClear();
      await new MaintenanceAttachmentsService(ctx).remove(REQ_ID, 'att-1');
      return { ctx, stub };
    };
    const rowWasDeleted = (stub: { chainArgs: Map<string, unknown[][]> }) =>
      expect(stub.chainArgs.get('maintenance_request_attachments.delete')).toContainEqual(['id', 'att-1']);

    it.each([
      ['a different first folder', `org-elsewhere/${REQ_ID}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg`],
      ['a different second folder', `${OTHER}.jpg`],
      ['a folder that is not a name', `org-test/./${REQ_ID}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg`],
      ['a name an upload never has', `${PHOTO_DIR}/cover.jpg`],
    ])('a row with %s: the row is deleted, nothing is deleted from storage, and it is reported with ids only', async (_what, path) => {
      const { stub, ctx } = await removeRow(path, `${OTHER}-thumb.webp`);
      rowWasDeleted(stub);
      expect(adminRemoveMock).not.toHaveBeenCalled();
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'maintenance_request.attachment_removed' }),
        ctx,
      );
      const reports = vi.mocked(reportError).mock.calls.filter(
        ([, c]) => c.tag === 'maintenance.photos.remove_path_skipped',
      );
      expect(reports).toHaveLength(1);
      expect(reports[0]![1].extra).toEqual({ requestId: REQ_ID, attachmentId: 'att-1' });
      expect(JSON.stringify(reports[0])).not.toContain('dddddddd');
    });

    it('a thumbnail that is not the photo\'s own is left alone; the photo is deleted', async () => {
      const { stub } = await removeRow(PHOTO_A, PHOTO_B);
      rowWasDeleted(stub);
      expect(adminRemoveMock).toHaveBeenCalledWith([PHOTO_A]);
    });

    it('a thumbnail in another folder is left alone; the photo is deleted', async () => {
      await removeRow(PHOTO_A, `${OTHER}-thumb.webp`);
      expect(adminRemoveMock).toHaveBeenCalledWith([PHOTO_A]);
    });

    it('a request id typed in uppercase still deletes the photo and its thumbnail', async () => {
      const { ctx } = build({
        'maintenance_request_attachments.select': {
          data: { id: 'att-1', storage_path: LETTER_PHOTO, thumbnail_path: LETTER_THUMB },
          error: null,
        },
        'maintenance_request_attachments.delete': { data: { id: 'att-1' }, error: null },
      });
      await new MaintenanceAttachmentsService(ctx).remove(LETTER_REQ.toUpperCase(), 'att-1');
      expect(adminRemoveMock).toHaveBeenCalledWith([LETTER_PHOTO, LETTER_THUMB]);
    });
  });
});

describe('viewPhotos', () => {
  it('mints signed URLs via the ADMIN client and is NOT module-gated — attachment reads ride RLS + signed URLs, matching maintenance-requests.ts list()/get() (0314 Q3)', async () => {
    const { stub, ctx } = build(
      {
        'maintenance_request_attachments.select': {
          data: [
            {
              id: 'att-1',
              storage_path: PHOTO_A,
              thumbnail_path: PHOTO_A_THUMB,
              original_filename: 'photo.jpg',
              width: 10,
              height: 20,
              kind: 'requester',
            },
          ],
          error: null,
        },
      },
      // Module explicitly DISABLED — proves this read path survives a disable.
      { enabledModules: new Set<ModuleId>(DEFAULT_MODULE_IDS) },
    );

    const { photos: res, notLoadedCount } = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(notLoadedCount).toBe(0);

    expect(res).toEqual([
      {
        id: 'att-1',
        originalFilename: 'photo.jpg',
        url: 'https://mock/view-signed',
        thumbUrl: 'https://mock/view-signed',
        width: 10,
        height: 20,
        kind: 'requester',
      },
    ]);
    // ADMIN client used (never ctx.supabase — RLS-scoped visibility already
    // happened via the row select above; signing is org-agnostic).
    expect(createAdminClientMock).toHaveBeenCalled();
    // Minor 11 — ONE batched createSignedUrls call covering both the master
    // and the thumb path, 1-hour TTL, literal-pinned. Not a per-row call.
    expect(adminCreateSignedUrlsMock).toHaveBeenCalledTimes(1);
    expect(adminCreateSignedUrlsMock).toHaveBeenCalledWith(
      [PHOTO_A, PHOTO_A_THUMB],
      3600,
    );
    void stub;
  });

  it('batches every master + thumb path across MULTIPLE rows into a single createSignedUrls call, and maps EACH row\'s own kind through — a mixed requester/resolution result never collapses to one value', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: [
          { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: PHOTO_A_THUMB, original_filename: 'a.jpg', width: 1, height: 1, kind: 'requester' },
          { id: 'att-2', storage_path: PHOTO_B, thumbnail_path: null, original_filename: 'b.jpg', width: null, height: null, kind: 'resolution' },
        ],
        error: null,
      },
    });
    const { photos: res, notLoadedCount } = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(notLoadedCount).toBe(0);
    expect(res).toHaveLength(2);
    expect(res.map((p) => p.kind)).toEqual(['requester', 'resolution']);
    expect(adminCreateSignedUrlsMock).toHaveBeenCalledTimes(1);
    expect(adminCreateSignedUrlsMock).toHaveBeenCalledWith(
      [PHOTO_A, PHOTO_A_THUMB, PHOTO_B],
      3600,
    );
  });

  it('an empty result never calls storage at all', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': { data: [], error: null },
    });
    const { photos: res, notLoadedCount } = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(notLoadedCount).toBe(0);
    expect(res).toEqual([]);
    expect(adminCreateSignedUrlsMock).not.toHaveBeenCalled();
  });

  // B110: one photo that does not sign used to throw, so the whole request
  // failed to open on the web and the phone. It is now left out and counted;
  // a caller is still never handed a null URL (recurring bug #6).
  it('leaves out a photo whose master does not sign, returns the rest, counts it and reports it once with ids only', async () => {
    adminCreateSignedUrlsMock.mockResolvedValueOnce({
      data: [
        { error: null, path: PHOTO_A, signedUrl: 'https://mock/a' },
        { error: 'Object not found', path: PHOTO_B, signedUrl: null },
        { error: null, path: PHOTO_C, signedUrl: 'https://mock/c' },
      ],
      error: null,
    });
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: [
          { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null, original_filename: 'a.jpg', width: null, height: null, kind: 'requester' },
          { id: 'att-2', storage_path: PHOTO_B, thumbnail_path: null, original_filename: 'b.jpg', width: null, height: null, kind: 'requester' },
          { id: 'att-3', storage_path: PHOTO_C, thumbnail_path: null, original_filename: 'c.jpg', width: null, height: null, kind: 'resolution' },
        ],
        error: null,
      },
    });
    vi.mocked(reportError).mockClear();
    const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(res.photos.map((p) => p.id)).toEqual(['att-1', 'att-3']);
    expect(res.photos.every((p) => typeof p.url === 'string' && p.url.length > 0)).toBe(true);
    expect(res.notLoadedCount).toBe(1);
    const reports = vi.mocked(reportError).mock.calls.filter(
      ([, context]) => context.tag === 'maintenance.photos.sign_row_failed',
    );
    expect(reports).toHaveLength(1);
    expect(reports[0]![1].extra).toEqual({ requestId: REQ_ID, attachmentIds: 'att-2', notLoaded: 1 });
    expect(JSON.stringify(reports[0])).not.toContain('org-test/');
    expect(JSON.stringify(reports[0])).not.toContain('b.jpg');
  });

  it('counts a photo the batch answer leaves out altogether', async () => {
    adminCreateSignedUrlsMock.mockResolvedValueOnce({ data: [], error: null });
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: [{ id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null, original_filename: 'p.jpg', width: null, height: null }],
        error: null,
      },
    });
    const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(res).toEqual({ photos: [], notLoadedCount: 1 });
  });

  it('when the signing call itself fails, no photo is returned and every one is counted', async () => {
    adminCreateSignedUrlsMock.mockResolvedValueOnce({ data: null, error: { message: 'quota exceeded' } });
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: [
          { id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null, original_filename: 'p.jpg', width: null, height: null },
          { id: 'att-2', storage_path: PHOTO_B, thumbnail_path: null, original_filename: 'q.jpg', width: null, height: null },
        ],
        error: null,
      },
    });
    vi.mocked(reportError).mockClear();
    const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(res).toEqual({ photos: [], notLoadedCount: 2 });
    expect(
      vi.mocked(reportError).mock.calls.filter(([, c]) => c.tag === 'maintenance.photos.sign_failed'),
    ).toHaveLength(1);
  });

  it('still throws when the photo rows themselves cannot be read', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': { data: null, error: { message: 'boom' } },
    });
    await expect(new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  // Photo paths are checked against the request's own folder before they are
  // signed: a row is signed only when its path is the shape finalize records
  // for THIS request, {org}/{request}/{uuid}.{jpg|jpeg|png|webp}.
  describe('photo paths are checked against the request\'s own folder before they are signed', () => {
    const OTHER_REQUEST = '22222222-2222-4222-8222-222222222222';
    const row = (id: string, storage_path: string, thumbnail_path: string | null = null) => ({
      id,
      storage_path,
      thumbnail_path,
      original_filename: `${id}.jpg`,
      width: null,
      height: null,
      kind: 'requester',
    });
    const NAME = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    it.each([
      ['a different first folder', `org-other/${REQ_ID}/${NAME}.jpg`],
      ['a different second folder', `org-test/${OTHER_REQUEST}/${NAME}.jpg`],
      ['more folders than an upload has', `${PHOTO_DIR}/extra/${NAME}.jpg`],
      ['a folder that is not a name', `${PHOTO_DIR}/../${OTHER_REQUEST}/${NAME}.jpg`],
      ['a name an upload never has', `${PHOTO_DIR}/cover.jpg`],
      ['a file type photos never have', `${PHOTO_DIR}/${NAME}.svg`],
    ])('a row with %s is not signed, is counted as not loaded, and the rest still load', async (_what, path) => {
      const { ctx } = build({
        'maintenance_request_attachments.select': {
          data: [row('att-1', PHOTO_A, PHOTO_A_THUMB), row('att-2', path)],
          error: null,
        },
      });
      vi.mocked(reportError).mockClear();
      const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      expect(res.photos.map((p) => p.id)).toEqual(['att-1']);
      expect(res.notLoadedCount).toBe(1);
      // Only the request's own paths were sent to be signed.
      expect(adminCreateSignedUrlsMock).toHaveBeenCalledTimes(1);
      expect(adminCreateSignedUrlsMock).toHaveBeenCalledWith([PHOTO_A, PHOTO_A_THUMB], 3600);
      const reports = vi.mocked(reportError).mock.calls.filter(
        ([, c]) => c.tag === 'maintenance.photos.sign_row_failed',
      );
      expect(reports).toHaveLength(1);
      expect(reports[0]![1].extra).toEqual({ requestId: REQ_ID, attachmentIds: 'att-2', notLoaded: 1 });
    });

    it('when no row is in the request\'s folder, nothing is signed and every photo is counted', async () => {
      const { ctx } = build({
        'maintenance_request_attachments.select': {
          data: [row('att-1', `org-test/${OTHER_REQUEST}/${NAME}.jpg`)],
          error: null,
        },
      });
      const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      expect(res).toEqual({ photos: [], notLoadedCount: 1 });
      expect(adminCreateSignedUrlsMock).not.toHaveBeenCalled();
    });

    it('a thumbnail that is not the photo\'s own is not signed, and the photo shows without it', async () => {
      const { ctx } = build({
        'maintenance_request_attachments.select': {
          data: [row('att-1', PHOTO_A, `org-test/${OTHER_REQUEST}/${NAME}-thumb.webp`), row('att-2', PHOTO_B, PHOTO_A_THUMB)],
          error: null,
        },
      });
      const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      expect(res.notLoadedCount).toBe(0);
      expect(res.photos.map((p) => [p.id, p.thumbUrl])).toEqual([
        ['att-1', null],
        ['att-2', null],
      ]);
      expect(adminCreateSignedUrlsMock).toHaveBeenCalledWith([PHOTO_A, PHOTO_B], 3600);
    });

    it('a photo of every allowed type, with its own thumbnail, still signs', async () => {
      const paths = ['jpg', 'jpeg', 'png', 'webp'].map((ext) => `${PHOTO_DIR}/${NAME}.${ext}`);
      const { ctx } = build({
        'maintenance_request_attachments.select': {
          data: paths.map((p, i) => row(`att-${i}`, p, `${PHOTO_DIR}/${NAME}-thumb.webp`)),
          error: null,
        },
      });
      const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      expect(res.notLoadedCount).toBe(0);
      expect(res.photos).toHaveLength(4);
      expect(res.photos.every((p) => p.thumbUrl !== null)).toBe(true);
    });
  });

  it('a request id typed in uppercase still loads its photos', async () => {
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: [{ id: 'att-1', storage_path: LETTER_PHOTO, thumbnail_path: LETTER_THUMB, original_filename: 'a.jpg', width: null, height: null, kind: 'requester' }],
        error: null,
      },
    });
    const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(LETTER_REQ.toUpperCase());
    expect(res.notLoadedCount).toBe(0);
    expect(res.photos.map((p) => p.id)).toEqual(['att-1']);
    expect(adminCreateSignedUrlsMock).toHaveBeenCalledWith([LETTER_PHOTO, LETTER_THUMB], 3600);
  });

  describe('the row read is bounded', () => {
    const manyRows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `att-${i}`,
        // In the request's folder, with no file behind it.
        storage_path: `${PHOTO_DIR}/${String(i).padStart(8, '0')}-0000-4000-8000-000000000000.jpg`,
        thumbnail_path: null,
        original_filename: `${i}.jpg`,
        width: null,
        height: null,
        kind: 'requester',
      }));

    it('reads at most MAINTENANCE_PHOTO_ROWS_MAX rows, ordered as before, with the count of all of them', async () => {
      const { ctx, stub } = build({
        'maintenance_request_attachments.select': { data: [], error: null, count: 0 },
      });
      await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      const methods = stub.chains.get('maintenance_request_attachments.select')!;
      const args = stub.chainArgs.get('maintenance_request_attachments.select')!;
      expect(args[methods.indexOf('select')]![1]).toEqual({ count: 'exact' });
      expect(methods.filter((m) => m === 'order').map((_, i) => args[methods.indexOf('order') + i]![0])).toEqual([
        'sort_order',
        'created_at',
      ]);
      expect(args[methods.indexOf('limit')]).toEqual([MAINTENANCE_PHOTO_ROWS_MAX]);
      expect(MAINTENANCE_PHOTO_ROWS_MAX).toBe(64);
    });

    it('rows past the bound are counted as not loaded, and one signing call stays small', async () => {
      const { ctx } = build({
        'maintenance_request_attachments.select': {
          data: manyRows(MAINTENANCE_PHOTO_ROWS_MAX),
          error: null,
          count: 700,
        },
      });
      const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      expect(res.photos).toHaveLength(MAINTENANCE_PHOTO_ROWS_MAX);
      expect(res.notLoadedCount).toBe(700 - MAINTENANCE_PHOTO_ROWS_MAX);
      expect(adminCreateSignedUrlsMock).toHaveBeenCalledTimes(1);
      expect(adminCreateSignedUrlsMock.mock.calls[0]![0].length).toBeLessThanOrEqual(MAINTENANCE_PHOTO_ROWS_MAX * 2);
    });

    it('the report lists at most 20 ids and says how many there were', async () => {
      adminCreateSignedUrlsMock.mockResolvedValueOnce({ data: [], error: null });
      const { ctx } = build({
        'maintenance_request_attachments.select': { data: manyRows(30), error: null },
      });
      vi.mocked(reportError).mockClear();
      const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
      expect(res.notLoadedCount).toBe(30);
      const [report] = vi.mocked(reportError).mock.calls.filter(
        ([, c]) => c.tag === 'maintenance.photos.sign_row_failed',
      );
      const extra = report![1].extra as { attachmentIds: string; notLoaded: number };
      expect(extra.attachmentIds.split(',')).toHaveLength(20);
      expect(extra.notLoaded).toBe(30);
      expect(report![1].organizationId).toBe('org-test');
    });
  });

  it('a signing call that fails as a whole is reported at error level, with ids and counts only, and the request still opens', async () => {
    adminCreateSignedUrlsMock.mockResolvedValueOnce({ data: null, error: { message: 'storage unavailable' } });
    const { ctx } = build({
      'maintenance_request_attachments.select': {
        data: [{ id: 'att-1', storage_path: PHOTO_A, thumbnail_path: null, original_filename: 'p.jpg', width: null, height: null }],
        error: null,
      },
    });
    vi.mocked(reportError).mockClear();
    const res = await new MaintenanceAttachmentsService(ctx).viewPhotos(REQ_ID);
    expect(res).toEqual({ photos: [], notLoadedCount: 1 });
    const [report] = vi.mocked(reportError).mock.calls.filter(([, c]) => c.tag === 'maintenance.photos.sign_failed');
    expect(report![1].level).toBe('error');
    expect(report![1].organizationId).toBe('org-test');
    expect(report![1].extra).toEqual({ requestId: REQ_ID, photos: 1 });
    expect(JSON.stringify(report)).not.toContain(PHOTO_DIR);
  });
});
