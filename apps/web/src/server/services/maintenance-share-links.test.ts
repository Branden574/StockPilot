import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Per-file mocks — audit is side-effecting, matches Task 8/9's own test files.
vi.mock('@/server/services/audit', () => ({
  audit: vi.fn(async () => undefined),
}));

// share_links has NO authenticated write policy (0314) — every write AND
// the anonymous resolver run on the ADMIN client, never ctx.supabase. The
// shared makeSupabaseStub()'s default storage.from() already returns a
// generic, opaque signed URL for createSignedUrl (`https://mock/signed`) —
// unused by this service post fix-wave-C1 (the resolver no longer touches
// Storage at all; see the `resolveMaintenanceShareToken` describe block).
const { createAdminClientMock } = vi.hoisted(() => ({ createAdminClientMock: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: createAdminClientMock,
}));

// The service key stands in for the rebuildable-link key's source; a dull
// value under a neutral name (secret-shaped-fixtures guard).
const SIGNING_VALUE = 'share-link-test-value';
const h = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }));
vi.mock('@/lib/env', () => ({ env: h.env }));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: 0 })),
}));

import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';

import { audit } from './audit';
import { deriveShareToken, shareLinkKey } from './maintenance-share-link-token';
import {
  hashShareToken,
  lateRevokeSince,
  listResolutionProofProxyPhotos,
  MaintenanceShareLinksService,
  resolveMaintenanceSharePhoto,
  resolveMaintenanceShareToken,
} from './maintenance-share-links';
import { MAINTENANCE_PHOTO_ROWS_MAX } from '@/lib/maintenance-photo-paths';

// `maintenance_requests` is `defaultOnFor: []` (0314) so it is NOT part of
// DEFAULT_MODULE_IDS — every test expecting success must opt it in
// explicitly (landmine #22, mirrored from Task 8/9's own test files).
const ENABLED_MODULES = new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'maintenance_requests']);

const REQ_ID = '11111111-1111-4111-8111-111111111111';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
const LINK_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_LINK_ID = '44444444-4444-4444-8444-444444444444';
const DAY_MS = 24 * 60 * 60 * 1000;
/** A fixed clock for every test that reads one (deterministic ends). */
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

function build(
  canned: Parameters<typeof makeSupabaseStub>[0] = {},
  overrides: Parameters<typeof makeServiceContext>[1] = {},
) {
  const stub = makeSupabaseStub(canned);
  const ctx = makeServiceContext(stub.client, {
    enabledModules: ENABLED_MODULES,
    organizationId: ORG_ID,
    ...overrides,
  });
  return { stub, ctx };
}

/** Wires a FRESH admin-client stub (the service-role client — separate from
 *  ctx.supabase) and returns it for chainArgs assertions. */
function buildAdmin(canned: Parameters<typeof makeSupabaseStub>[0] = {}) {
  const adminStub = makeSupabaseStub(canned);
  createAdminClientMock.mockReturnValue(adminStub.client);
  return adminStub;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.env.SUPABASE_SERVICE_ROLE_KEY = SIGNING_VALUE;
});

describe('hashShareToken', () => {
  it('is the SHA-256 hex digest of the FULL token — a real hash function, not a slice/prefix (fix wave m6)', () => {
    const token = 'e'.repeat(64);
    const expected = createHash('sha256').update(token).digest('hex');
    expect(hashShareToken(token)).toBe(expected);
    expect(hashShareToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('two tokens sharing the same first 32 hex chars hash to DIFFERENT digests — a slice(0,32) key would collide these onto one rate-limit bucket', () => {
    const shared32 = 'a'.repeat(32);
    const tokenA = `${shared32}${'1'.repeat(32)}`;
    const tokenB = `${shared32}${'2'.repeat(32)}`;
    expect(hashShareToken(tokenA)).not.toBe(hashShareToken(tokenB));
  });

  it('never contains the plaintext token as a substring — the whole point is to avoid persisting a working credential fragment', () => {
    const token = 'b'.repeat(64);
    expect(hashShareToken(token)).not.toContain(token.slice(0, 32));
  });
});

/** A live row whose token this server can make again (the row a hand-out
 *  wrote: token_hash = sha256(HMAC token of its own id)). */
function rebuildableRow(expiresAt: string, linkId = LINK_ID) {
  const token = deriveShareToken(shareLinkKey(SIGNING_VALUE), {
    organizationId: ORG_ID,
    maintenanceRequestId: REQ_ID,
    linkId,
  })!;
  return { token, row: { id: linkId, token_hash: hashShareToken(token), expires_at: expiresAt } };
}

/** A live row made with random bytes before rebuildable links. */
function legacyRow(expiresAt: string) {
  return { id: LINK_ID, token_hash: hashShareToken('c'.repeat(64)), expires_at: expiresAt };
}

/** Answers the reads of the link table: the newest-row read (ordered by
 *  created_at), which answers both "the live link" and "a manager's
 *  revoke", and the after-insert check for a revoke that landed late
 *  (the request's other rows, newest first: it excludes our own row by id,
 *  none unless a test says so). */
function linkReads(
  live: Record<string, unknown> | null,
  newest: unknown = live ? { ...live, active: true, revoked_at: null } : null,
  late: unknown[] = [],
) {
  return {
    'maintenance_request_share_links.select': (call: MockCall) =>
      call.methods.includes('neq')
        ? { data: late, error: null }
        : { data: newest, error: null },
  };
}

const REVOKED_NEWEST = { active: false, revoked_at: '2026-11-30T00:00:00.000Z' };

const OWN_REQUEST_ROW = { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: null }, error: null } };

describe('issueLink (reuse-or-make, never rotate)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks parent visibility via the RLS-scoped ctx client BEFORE touching the admin client (chainArgs-pinned)', async () => {
    const { stub, ctx } = build(OWN_REQUEST_ROW);
    buildAdmin();

    await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    const args = stub.chainArgs.get('maintenance_requests.select')!;
    expect(args).toContainEqual(['organization_id', ctx.organizationId]);
    expect(args).toContainEqual(['id', REQ_ID]);
  });

  it('not_found when the parent request is not visible to this caller — never touches the link table', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: null, error: null } });
    const adminStub = buildAdmin();

    await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(adminStub.fromCalls).not.toContain('maintenance_request_share_links');
  });

  it('no live link: makes one with a caller-chosen row id, a token the server can make again, an end exactly 180 days out, on the ADMIN client, and audits it', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const adminStub = buildAdmin();

    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    expect(res.token).toMatch(/^[0-9a-f]{64}$/);
    expect(res.url).toBe(`https://stockpilotusa.com/m/${res.token}`);
    expect(res.expiresAt).toBe(new Date(NOW + 180 * DAY_MS).toISOString());

    const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<
      string,
      unknown
    >;
    expect(insert.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(insert.organization_id).toBe(ORG_ID);
    expect(insert.maintenance_request_id).toBe(REQ_ID);
    expect(insert.active).toBe(true);
    expect(insert.expires_at).toBe(res.expiresAt);
    expect(insert.created_by).toBe(ctx.userId);
    // The returned token is the one the row's id makes again.
    expect(
      deriveShareToken(shareLinkKey(SIGNING_VALUE), {
        organizationId: ORG_ID,
        maintenanceRequestId: REQ_ID,
        linkId: insert.id as string,
      }),
    ).toBe(res.token);
    expect(checkRateLimit).toHaveBeenCalledWith(`maintenance:share-link:${ctx.userId}`, 60, 60 * 60 * 1000, 'closed');
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'maintenance_request.share_link_created',
        entityId: REQ_ID,
        extra: { expires_at: res.expiresAt, reason: 'explicit' },
      }),
      ctx,
    );
  });

  it('SECURITY PROPERTY (MED-26 a) — the row written carries token_hash = sha256(returned token) and NO token under any key', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const adminStub = buildAdmin();

    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<
      string,
      unknown
    >;
    expect(insert.token_hash).toBe(createHash('sha256').update(res.token).digest('hex'));
    expect(insert).not.toHaveProperty('token');
    for (const value of Object.values(insert)) {
      expect(String(value)).not.toContain(res.token);
    }
  });

  it('two links made for the same request get different tokens (each row id is fresh)', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    buildAdmin();
    const a = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);
    buildAdmin();
    const b = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);
    expect(a.token).not.toBe(b.token);
  });

  it('REQUIREMENT — a live link it can make again is REUSED: the same URL, no insert, nothing ended', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const fresh = new Date(NOW + 180 * DAY_MS).toISOString();
    const { token, row } = rebuildableRow(fresh);
    const adminStub = buildAdmin(linkReads(row));

    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    expect(res.token).toBe(token);
    expect(res.expiresAt).toBe(fresh);
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('REQUIREMENT — the end date never moves: a reused link keeps the end it was made with, nothing written, nothing audited', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const end = new Date(NOW + 40 * DAY_MS).toISOString();
    const { token, row } = rebuildableRow(end);
    const adminStub = buildAdmin(linkReads(row));

    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    expect(res).toMatchObject({ token, expiresAt: end });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('near its end (two days left) the live link is still reused as is: the table holds one live link per request, so a new one is made only once it has ended', async () => {
    const { ctx } = build({
      ...OWN_REQUEST_ROW,
      'maintenance_request_attachments.select': { data: null, error: null, count: 1 },
    });
    const end = new Date(NOW + 2 * DAY_MS).toISOString();
    const { token, row } = rebuildableRow(end);
    const adminStub = buildAdmin(linkReads(row));

    const res = await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);

    expect(res).toMatchObject({ token, expiresAt: end });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
  });

  it('a live link made with random bytes (cannot be made again) is REPLACED by this explicit call: ended by id, revoked_at untouched, then a new one made', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const adminStub = buildAdmin({
      ...linkReads(legacyRow(new Date(NOW + 90 * DAY_MS).toISOString())),
      'maintenance_request_share_links.update': { data: { id: LINK_ID }, error: null },
    });

    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    const update = adminStub.chainArgs.get('maintenance_request_share_links.update')!;
    expect(update[0]).toEqual([{ active: false }]);
    expect(update).toContainEqual(['id', LINK_ID]);
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeDefined();
    expect(res.token).toMatch(/^[0-9a-f]{64}$/);
  });

  it('an expired-but-still-active row is ended and a new link made', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const { row } = rebuildableRow(new Date(NOW - 1).toISOString());
    const adminStub = buildAdmin({
      ...linkReads(row),
      'maintenance_request_share_links.update': { data: { id: LINK_ID }, error: null },
    });

    await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);

    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')![0]).toEqual([{ active: false }]);
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeDefined();
  });

  it('a lost race (23505 against the one-live-row index) hands back the WINNER\'s link, made again from its row', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const winner = rebuildableRow(new Date(NOW + 180 * DAY_MS).toISOString(), OTHER_LINK_ID);
    let reads = 0;
    buildAdmin({
      'maintenance_request_share_links.select': (call: MockCall) => {
        if (call.methods.includes('neq')) return { data: [], error: null };
        reads += 1;
        return { data: reads === 1 ? null : { ...winner.row, active: true, revoked_at: null }, error: null };
      },
      'maintenance_request_share_links.insert': { data: null, error: { message: 'dup', code: '23505' } },
    });

    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);
    expect(res.token).toBe(winner.token);
    expect(audit).not.toHaveBeenCalled();
  });

  it('a non-23505 insert failure surfaces as internal_error', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    buildAdmin({
      'maintenance_request_share_links.insert': { data: null, error: { message: 'boom', code: 'XX000' } },
    });
    await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('over the hourly limit for NEW links: a conflict, nothing written', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 61, resetAt: 0 });
    const { ctx } = build(OWN_REQUEST_ROW);
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'conflict' });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('fails closed without the service key: nothing made', async () => {
    h.env.SUPABASE_SERVICE_ROLE_KEY = '';
    const { ctx } = build(OWN_REQUEST_ROW);
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('MUTATION GUARD — module gate: rejects when maintenance_requests is disabled for the org, and never reaches the admin client', async () => {
    const { ctx } = build({}, { enabledModules: new Set<ModuleId>(DEFAULT_MODULE_IDS) });
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({
      code: 'module_disabled',
    });
    expect(adminStub.fromCalls).toEqual([]);
  });

  describe('fix wave I3 — handing out a link is a bigger privilege than merely reading the request', () => {
    it('MUTATION GUARD — a read_all-only holder (does not own this one) is REFUSED — nothing made', async () => {
      const { ctx } = build(
        { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'someone-else' }, error: null } },
        { permissions: new Set(['maintenance_requests:read_all']) },
      );
      const adminStub = buildAdmin();
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'forbidden' });
      expect(adminStub.fromCalls).toEqual([]);
    });

    it('the OWNING requester, holding only submit, succeeds', async () => {
      const { ctx } = build(
        { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'user-test' }, error: null } },
        { permissions: new Set(['maintenance_requests:submit']) },
      );
      buildAdmin();
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).resolves.toMatchObject({
        url: expect.stringMatching(/^https:\/\/stockpilotusa\.com\/m\/[0-9a-f]{64}$/),
      });
    });

    it("a submit-only caller who is not the request's own requester is REFUSED", async () => {
      const { ctx } = build(
        { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'someone-else' }, error: null } },
        { permissions: new Set(['maintenance_requests:submit']) },
      );
      buildAdmin();
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'forbidden' });
    });

    it('a manage holder hands out a link for a request they do NOT own', async () => {
      const { ctx } = build(
        { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'someone-else' }, error: null } },
        { permissions: new Set(['maintenance_requests:manage']) },
      );
      buildAdmin();
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).resolves.toBeDefined();
    });
  });
});

describe('ensureDraftLink (the link every email draft carries)', () => {
  const PHOTOS = (count: number) => ({
    'maintenance_request_attachments.select': { data: null, error: null, count },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('with a requester photo and no live link: makes one and audits reason "draft"', async () => {
    const { stub, ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(2) });
    buildAdmin();

    const res = await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);

    expect(res?.url).toMatch(/^https:\/\/stockpilotusa\.com\/m\/[0-9a-f]{64}$/);
    const countArgs = stub.chainArgs.get('maintenance_request_attachments.select')!;
    expect(countArgs).toContainEqual(['kind', 'requester']);
    expect(countArgs).toContainEqual(['maintenance_request_id', REQ_ID]);
    expect(countArgs).toContainEqual(['organization_id', ORG_ID]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'maintenance_request.share_link_created', extra: expect.objectContaining({ reason: 'draft' }) }),
      ctx,
    );
  });

  it('REQUIREMENT — opened again (by anyone eligible, any device): the SAME URL, nothing ended', async () => {
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) });
    const { token, row } = rebuildableRow(new Date(NOW + 180 * DAY_MS).toISOString());
    const adminStub = buildAdmin(linkReads(row));

    const first = await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);
    const second = await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);

    expect(first?.token).toBe(token);
    expect(second?.token).toBe(token);
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('no requester photo (resolution photos do not count): null, the link table never touched', async () => {
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(0) });
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
    expect(adminStub.fromCalls).toEqual([]);
  });

  it("the organization's off switch: null, nothing made, photos not even counted", async () => {
    const { stub, ctx } = build({
      ...OWN_REQUEST_ROW,
      ...PHOTOS(3),
      'organization_modules.select': { data: { settings: { includeShareLinksInEmail: false } }, error: null },
    });
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
    expect(stub.fromCalls).not.toContain('maintenance_request_attachments');
    expect(adminStub.fromCalls).toEqual([]);
  });

  it('REQUIREMENT — a live link it cannot make again is KEPT (a draft never ends a link someone sent): null, nothing written', async () => {
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) });
    const adminStub = buildAdmin(linkReads(legacyRow(new Date(NOW + 90 * DAY_MS).toISOString())));
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('over the hourly limit: null (the draft goes out without a link), nothing written', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 61, resetAt: 0 });
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) });
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('without the service key: null, nothing made', async () => {
    h.env.SUPABASE_SERVICE_ROLE_KEY = '';
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) });
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('a read_all-only viewer of someone else\'s request is refused (the screens then draft without a link)', async () => {
    const { ctx } = build(
      { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'someone-else' }, error: null }, ...PHOTOS(1) },
      { permissions: new Set(['maintenance_requests:read_all']) },
    );
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).rejects.toMatchObject({ code: 'forbidden' });
    expect(adminStub.fromCalls).toEqual([]);
  });

  it('authenticator owed: mfa_required before anything is read', async () => {
    const { stub, ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) }, { mfaRequired: true, mfaSatisfied: false });
    await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).rejects.toMatchObject({
      details: { reason: 'mfa_required' },
    });
    expect(stub.fromCalls).toEqual([]);
  });

  it('REQUIREMENT — a revoke sticks: with the newest row revoked by a manager, every draft-open answers null and writes nothing', async () => {
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) });
    const adminStub = buildAdmin(linkReads(null, REVOKED_NEWEST));
    const svc = new MaintenanceShareLinksService(ctx);
    await expect(svc.ensureDraftLink(REQ_ID)).resolves.toBeNull();
    await expect(svc.ensureDraftLink(REQ_ID)).resolves.toBeNull();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    // The marker is the newest row: ordered by created_at, newest first.
    const newestRead = adminStub.chainArgsAll
      .get('maintenance_request_share_links.select')!
      .find((args) => args.some((a) => a[0] === 'created_at'))!;
    expect(newestRead).toContainEqual(['created_at', { ascending: false }]);
    expect(newestRead).toContainEqual(['organization_id', ORG_ID]);
    expect(newestRead).toContainEqual(['maintenance_request_id', REQ_ID]);
  });

  it('a link that simply ran out (newest row ended without revoked_at) is no marker: the next draft makes a new link', async () => {
    const { ctx } = build({ ...OWN_REQUEST_ROW, ...PHOTOS(1) });
    const adminStub = buildAdmin(linkReads(null, { active: false, revoked_at: null }));
    const res = await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);
    expect(res?.url).toMatch(/\/m\/[0-9a-f]{64}$/);
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeDefined();
  });
});

describe('issueLink after a manager revoked the link', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolve() and other default calls are refused (conflict), nothing made', async () => {
    const { ctx } = build(OWN_REQUEST_ROW, { permissions: new Set(['maintenance_requests:manage']) });
    const adminStub = buildAdmin(linkReads(null, REVOKED_NEWEST));
    await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'conflict' });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('the owning requester cannot turn links back on, even from the explicit button', async () => {
    const { ctx } = build(
      { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'user-test' }, error: null } },
      { permissions: new Set(['maintenance_requests:submit']) },
    );
    const adminStub = buildAdmin(linkReads(null, REVOKED_NEWEST));
    await expect(
      new MaintenanceShareLinksService(ctx).issueLink(REQ_ID, { restoreAfterRevoke: true }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it("a manager's explicit button turns links back on: a NEW row, so a NEW token", async () => {
    const { ctx } = build(OWN_REQUEST_ROW, { permissions: new Set(['maintenance_requests:manage']) });
    const revoked = rebuildableRow(new Date(NOW + 100 * DAY_MS).toISOString());
    const adminStub = buildAdmin(linkReads(null, REVOKED_NEWEST));
    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID, { restoreAfterRevoke: true });
    expect(res.token).not.toBe(revoked.token);
    const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<string, unknown>;
    expect(insert.id).not.toBe(LINK_ID);
  });
});

describe('getLinkState / getActiveLinkStatus (a read with NO address: nothing made, extended or ended)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('REQUIREMENT — a live link it can show: { expiresAt, canShow: true }, no address or token anywhere in the answer, no write', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const expiresAt = new Date(NOW + 30 * DAY_MS).toISOString();
    const { token, row } = rebuildableRow(expiresAt);
    const adminStub = buildAdmin(linkReads(row));

    const state = await new MaintenanceShareLinksService(ctx).getLinkState(REQ_ID);
    expect(state).toEqual({ live: { expiresAt, canShow: true }, revoked: false });
    expect(JSON.stringify(state)).not.toContain(token);
    expect(JSON.stringify(state)).not.toContain('/m/');
    await expect(new MaintenanceShareLinksService(ctx).getActiveLinkStatus(REQ_ID)).resolves.toEqual({
      expiresAt,
      canShow: true,
    });
    expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
  });

  it('a live link it cannot show: canShow false', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    const expiresAt = new Date(NOW + 30 * DAY_MS).toISOString();
    buildAdmin(linkReads(legacyRow(expiresAt)));
    await expect(new MaintenanceShareLinksService(ctx).getActiveLinkStatus(REQ_ID)).resolves.toEqual({
      expiresAt,
      canShow: false,
    });
  });

  it('revoked by a manager: { live: null, revoked: true }', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    buildAdmin(linkReads(null, REVOKED_NEWEST));
    await expect(new MaintenanceShareLinksService(ctx).getLinkState(REQ_ID)).resolves.toEqual({
      live: null,
      revoked: true,
    });
  });

  it('an expired-but-still-active row reads as null (no link)', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    buildAdmin(linkReads(legacyRow(new Date(NOW - 1).toISOString())));
    await expect(new MaintenanceShareLinksService(ctx).getActiveLinkStatus(REQ_ID)).resolves.toBeNull();
  });

  it('no active row -> null', async () => {
    const { ctx } = build(OWN_REQUEST_ROW);
    buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).getActiveLinkStatus(REQ_ID)).resolves.toBeNull();
  });

  it('same tier as issueLink: a read_all-only non-owner is refused; the owning requester with submit passes', async () => {
    const { ctx: readAll } = build(
      { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'someone-else' }, error: null } },
      { permissions: new Set(['maintenance_requests:read_all']) },
    );
    buildAdmin();
    await expect(new MaintenanceShareLinksService(readAll).getActiveLinkStatus(REQ_ID)).rejects.toMatchObject({
      code: 'forbidden',
    });

    const { ctx: owner } = build(
      { 'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'user-test' }, error: null } },
      { permissions: new Set(['maintenance_requests:submit']) },
    );
    buildAdmin();
    await expect(new MaintenanceShareLinksService(owner).getActiveLinkStatus(REQ_ID)).resolves.toBeNull();
  });

  it('not_found when the parent request is not visible to this caller', async () => {
    const { ctx } = build({ 'maintenance_requests.select': { data: null, error: null } });
    buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).getActiveLinkStatus(REQ_ID)).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('REQUIREMENT — every path that returns an address gives the authenticator answer first', () => {
  const OWN = {
    'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: 'user-test' }, error: null },
    'maintenance_request_attachments.select': { data: null, error: null, count: 1 },
  };
  it.each([
    ['issueLink', (svc: MaintenanceShareLinksService) => svc.issueLink(REQ_ID)],
    ['issueLink (restore)', (svc: MaintenanceShareLinksService) => svc.issueLink(REQ_ID, { restoreAfterRevoke: true })],
    ['ensureDraftLink', (svc: MaintenanceShareLinksService) => svc.ensureDraftLink(REQ_ID)],
  ])('%s: mfa_required, nothing read or written', async (_name, call) => {
    const { stub, ctx } = build(OWN, { mfaRequired: true, mfaSatisfied: false });
    const adminStub = buildAdmin();
    await expect(call(new MaintenanceShareLinksService(ctx))).rejects.toMatchObject({
      details: { reason: 'mfa_required' },
    });
    expect(stub.fromCalls).toEqual([]);
    expect(adminStub.fromCalls).toEqual([]);
  });
});

describe('revoke', () => {
  it('sets active=false + revoked_at (row-confirmed) and audits share_link_revoked', async () => {
    const { ctx } = build({}, { role: 'admin' });
    const adminStub = buildAdmin({
      'maintenance_request_share_links.update': { data: { id: 'link-1' }, error: null },
    });

    await new MaintenanceShareLinksService(ctx).revoke(REQ_ID);

    const updateArgs = adminStub.chainArgs.get('maintenance_request_share_links.update')![0]![0] as Record<
      string,
      unknown
    >;
    expect(updateArgs.active).toBe(false);
    expect(updateArgs.revoked_at).toEqual(expect.any(String));
    const filterArgs = adminStub.chainArgs.get('maintenance_request_share_links.update')!;
    expect(filterArgs).toContainEqual(['organization_id', ctx.organizationId]);
    expect(filterArgs).toContainEqual(['maintenance_request_id', REQ_ID]);
    expect(filterArgs).toContainEqual(['active', true]);

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'maintenance_request.share_link_revoked', entityId: REQ_ID }),
      ctx,
    );
  });

  it('MUTATION GUARD — no fail-open: a zero-row update result (nothing was active) throws not_found and never audits', async () => {
    const { ctx } = build({}, { role: 'admin' });
    buildAdmin({ 'maintenance_request_share_links.update': { data: null, error: null } });

    await expect(new MaintenanceShareLinksService(ctx).revoke(REQ_ID)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it('MUTATION GUARD — requires maintenance_requests:manage (a submit-only role is rejected)', async () => {
    const { ctx } = build({}, { role: 'staff' }); // staff holds submit but not manage (0314)
    const adminStub = buildAdmin();
    await expect(new MaintenanceShareLinksService(ctx).revoke(REQ_ID)).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(adminStub.fromCalls).not.toContain('maintenance_request_share_links');
  });

  it('MUTATION GUARD (I7) — a read_all-only ctx (visibility into every request, but not management) is refused too, LITERAL-PINNED to the manage permission string — read_all alone must never satisfy this gate', async () => {
    const { ctx } = build({}, { permissions: new Set(['maintenance_requests:read_all']) });
    const adminStub = buildAdmin();

    await expect(new MaintenanceShareLinksService(ctx).revoke(REQ_ID)).rejects.toMatchObject({
      code: 'forbidden',
      message: 'You do not have access to do that.',
      missingPermission: 'maintenance_requests:manage',
    });
    expect(adminStub.fromCalls).not.toContain('maintenance_request_share_links');
  });

  it('MUTATION GUARD — module gate: rejects when maintenance_requests is disabled', async () => {
    const { ctx } = build({}, { role: 'admin', enabledModules: new Set<ModuleId>(DEFAULT_MODULE_IDS) });
    await expect(new MaintenanceShareLinksService(ctx).revoke(REQ_ID)).rejects.toMatchObject({
      code: 'module_disabled',
    });
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });
});

describe('resolveMaintenanceShareToken', () => {
  const TOKEN = 'd'.repeat(64);
  const LINK_ORG = 'org-from-link';
  const LINK_REQ = 'req-from-link';
  const futureIso = new Date(Date.now() + 30 * DAY_MS).toISOString();
  const pastIso = new Date(Date.now() - DAY_MS).toISOString();

  const ACTIVE_LINK_ROW = {
    maintenance_request_id: LINK_REQ,
    organization_id: LINK_ORG,
    active: true,
    expires_at: futureIso,
  };
  // Fix wave 2 (C1b): `charter_id` is the raw FK column, never an embedded
  // `charters` object — resolveMaintenanceShareToken resolves the site name
  // through a SEPARATE, organization_id-scoped query
  // (resolveOrgScopedCharterName), never through an embed on this row. See
  // the "siteName resolution" describe block below for the tests proving
  // that separation actually holds under a foreign-org charter_id.
  const REQ_ROW = {
    request_number: 42,
    created_at: '2026-08-01T12:00:00Z',
    subject: 'AC not working in Room 204',
    description: 'Blowing warm air since yesterday afternoon.',
    charter_id: 'charter-1',
  };

  it('rejects a malformed token shape before ever touching the admin client', async () => {
    const res = await resolveMaintenanceShareToken('not-a-hex-token!!');
    expect(res).toBeNull();
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it('rejects an UPPERCASE-hex token — the /i flag was dropped (fix wave m7): no token this service ever minted is anything but lowercase', async () => {
    const res = await resolveMaintenanceShareToken('D'.repeat(64));
    expect(res).toBeNull();
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it('unknown token -> null', async () => {
    buildAdmin({ 'maintenance_request_share_links.select': { data: null, error: null } });
    await expect(resolveMaintenanceShareToken(TOKEN)).resolves.toBeNull();
  });

  it('MUTATION GUARD (I1a) + SECURITY PROPERTY (MED-26 b) — the lookup filters on token_hash = sha256(presented plaintext), never on the plaintext itself (chainArgs-pinned, digest computed independently)', async () => {
    const adminStub = buildAdmin({ 'maintenance_request_share_links.select': { data: null, error: null } });
    await resolveMaintenanceShareToken(TOKEN);
    const args = adminStub.chainArgs.get('maintenance_request_share_links.select')!;
    expect(args).toContainEqual(['token_hash', createHash('sha256').update(TOKEN).digest('hex')]);
    // The plaintext never reaches the query as a filter value.
    expect(args).not.toContainEqual(['token', TOKEN]);
    expect(args).not.toContainEqual(['token_hash', TOKEN]);
  });

  it('SECURITY PROPERTY (MED-26 c) — presenting the STORED HASH as if it were a token cannot resolve: the service digests every presented value, so the hash-of-the-hash is what gets compared, never the stored digest itself', async () => {
    // The stored at-rest value for TOKEN:
    const storedHash = createHash('sha256').update(TOKEN).digest('hex');
    const adminStub = buildAdmin({ 'maintenance_request_share_links.select': { data: null, error: null } });

    await resolveMaintenanceShareToken(storedHash);

    const args = adminStub.chainArgs.get('maintenance_request_share_links.select')!;
    // The comparison value is sha256(storedHash) — which can never equal
    // storedHash (a digest has no fixed point reachable here), so a row
    // whose token_hash IS storedHash can never match. If the service ever
    // regressed to comparing the presented value directly, this filter
    // would be ['token_hash', storedHash] and the assertion below trips.
    expect(args).toContainEqual([
      'token_hash',
      createHash('sha256').update(storedHash).digest('hex'),
    ]);
    expect(args).not.toContainEqual(['token_hash', storedHash]);
  });

  it('MUTATION GUARD — inactive (revoked) link -> null, indistinguishable from unknown, even though the parent request/attachments queries WOULD otherwise resolve to real data', async () => {
    // The downstream request/attachments queries are stubbed with valid data
    // on purpose: if the `active` check were ever dropped, this test would
    // catch it by getting a real (non-null) object back instead of null.
    buildAdmin({
      'maintenance_request_share_links.select': { data: { ...ACTIVE_LINK_ROW, active: false }, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null },
    });
    await expect(resolveMaintenanceShareToken(TOKEN)).resolves.toBeNull();
  });

  it('MUTATION GUARD — expired link -> null, indistinguishable from unknown/inactive, even though the parent request/attachments queries WOULD otherwise resolve to real data', async () => {
    // Same isolation as the inactive-link guard above: dropping the expiry
    // check would otherwise leak a real object here, not just skip a no-op.
    buildAdmin({
      'maintenance_request_share_links.select': { data: { ...ACTIVE_LINK_ROW, expires_at: pastIso }, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null },
    });
    await expect(resolveMaintenanceShareToken(TOKEN)).resolves.toBeNull();
  });

  it('a valid active link whose parent request no longer resolves in-org -> null (never a partial object)', async () => {
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': { data: null, error: null },
    });
    await expect(resolveMaintenanceShareToken(TOKEN)).resolves.toBeNull();
  });

  it('fix wave m4 — a whole-query attachments error returns null, never silently renders as a zero-photo page', async () => {
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': { data: null, error: { message: 'connection reset' } },
    });
    await expect(resolveMaintenanceShareToken(TOKEN)).resolves.toBeNull();
  });

  it('returns ONLY the allow-listed keys — an extra/future column on the row never leaks (pins the projection against schema drift)', async () => {
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': {
        data: {
          ...REQ_ROW,
          // Simulated future/sensitive columns. If the service ever regresses
          // to `select('*')` + delete-keys, or a fresh column gets added and
          // the allow-list isn't updated, one of these will show up in the
          // response and this test catches it.
          requester_email_snapshot: 'jane@example.com',
          requester_phone_snapshot: '555-0100-SECRET',
          requester_name_snapshot: 'Jane Smith',
          local_owner_user_id: 'owner-1',
          access_instructions: 'call the office first — SECRET',
          building: 'Main Building',
        },
        error: null,
      },
      'maintenance_request_attachments.select': { data: [], error: null },
    });

    const res = await resolveMaintenanceShareToken(TOKEN);
    expect(res).not.toBeNull();
    expect(Object.keys(res!).sort()).toEqual(
      ['createdAt', 'description', 'photos', 'requestNumber', 'resolution', 'siteName', 'subject'].sort(),
    );

    const json = JSON.stringify(res);
    expect(json).not.toContain('jane@example.com');
    expect(json).not.toContain('555-0100-SECRET');
    expect(json).not.toContain('Jane Smith');
    expect(json).not.toContain('owner-1');
    expect(json).not.toContain('SECRET');
  });

  it('scopes BOTH the request and the attachments queries by the resolved link\'s own organization_id + maintenance_request_id (chainArgs-pinned) — the only client input is the token, so this proves no cross-request/cross-org leak is even reachable', async () => {
    const adminStub = buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null },
    });

    await resolveMaintenanceShareToken(TOKEN);

    const reqArgs = adminStub.chainArgs.get('maintenance_requests.select')!;
    expect(reqArgs).toContainEqual(['id', LINK_REQ]);
    expect(reqArgs).toContainEqual(['organization_id', LINK_ORG]);

    const attArgs = adminStub.chainArgs.get('maintenance_request_attachments.select')!;
    expect(attArgs).toContainEqual(['maintenance_request_id', LINK_REQ]);
    expect(attArgs).toContainEqual(['organization_id', LINK_ORG]);
  });

  it('FIX WAVE C1 — never touches Storage to build the page projection: photos carry ONLY a filename, never a storage path or a signed URL', async () => {
    const adminStub = buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': {
        data: [
          {
            storage_path: `${LINK_ORG}/${LINK_REQ}/00000001-0000-4000-8000-000000000001.jpg`,
            mime_type: 'image/jpeg',
            safe_filename: 'break-room.jpg',
            kind: 'requester',
          },
        ],
        error: null,
      },
    });
    const createSignedUrl = vi.fn();
    adminStub.client.storage.from = vi.fn(() => ({ createSignedUrl }));

    const res = await resolveMaintenanceShareToken(TOKEN);

    expect(res!.photos).toEqual([{ filename: 'break-room.jpg', kind: 'requester' }]);
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(adminStub.client.storage.from).not.toHaveBeenCalled();

    // Realistic signed-URL shape check (the ORIGINAL version of this test —
    // reviewer M19b — mocked createSignedUrl to return an unrealistic
    // 'https://mock/signed-N' stand-in and passed trivially even though the
    // OLD implementation embedded the real signed URL straight into the
    // response). A genuine Supabase signed URL looks like:
    //   https://xyz.supabase.co/storage/v1/object/sign/maintenance-photos/<org>/<req>/<att>.jpg?token=...
    // Prove none of that shape can appear in the returned value at all.
    const json = JSON.stringify(res);
    expect(json).not.toContain('org-from-link/req-from-link');
    expect(json).not.toContain('maintenance-photos');
    expect(json).not.toContain('storage/v1');
    expect(json).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it('fix wave m4 — one malformed attachment row (empty storage_path) is skipped, not fatal, and never shifts other photos\' positions unexpectedly', async () => {
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': {
        data: [
          { storage_path: '', mime_type: 'image/jpeg', safe_filename: 'broken.jpg', kind: 'requester' },
          {
            storage_path: `${LINK_ORG}/${LINK_REQ}/00000002-0000-4000-8000-000000000002.jpg`,
            mime_type: 'image/webp',
            safe_filename: 'ok.jpg',
            kind: 'requester',
          },
        ],
        error: null,
      },
    });
    const res = await resolveMaintenanceShareToken(TOKEN);
    expect(res!.photos).toEqual([{ filename: 'ok.jpg', kind: 'requester' }]);
  });

  it('is NOT module-gated — a disabled module must not break a link that was already emailed (no assertModuleEnabled call is even possible here: there is no ServiceContext)', async () => {
    // No enabledModules concept reaches this function at all — its only
    // parameter is the token. Proven simply by the happy path succeeding
    // with no ctx/module wiring anywhere in this test.
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_requests.select': { data: REQ_ROW, error: null },
      'maintenance_request_attachments.select': { data: [], error: null },
    });
    await expect(resolveMaintenanceShareToken(TOKEN)).resolves.not.toBeNull();
  });

  /**
   * Fix wave 2 (C1b — defense in depth at the READ). The OLD implementation
   * embedded `charters!charter_id(name)` straight onto the
   * `maintenance_requests` select: under the ADMIN client, an embed follows
   * the `charter_id` FK regardless of org — the outer
   * `.eq('organization_id', ...)` scopes only the `maintenance_requests`
   * ROW, never the embedded `charters` row it points at. Layer (a)
   * (MaintenanceRequestsService re-deriving charterId against org on every
   * create/update, see maintenance-requests.test.ts's own C1 describe
   * blocks) stops NEW foreign-org attaches, but a row written BEFORE that
   * fix shipped could already carry a foreign-org charter_id — these tests
   * simulate exactly that pre-fix row and prove the READ itself cannot leak
   * it, independent of whether the WRITE side was ever patched.
   */
  describe('siteName resolution is org-scoped at the READ itself, independent of how charter_id got there (fix wave 2 / C1b)', () => {
    it('resolves siteName through a SECOND, organization_id-scoped charters query — chainArgs-pinned so dropping that scoping would be caught even though the mock is otherwise filter-blind', async () => {
      const adminStub = buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': { data: REQ_ROW, error: null },
        'maintenance_request_attachments.select': { data: [], error: null },
        'charters.select': { data: { name: 'Fresno Warehouse A' }, error: null },
      });
      const res = await resolveMaintenanceShareToken(TOKEN);
      expect(res!.siteName).toBe('Fresno Warehouse A');
      const args = adminStub.chainArgs.get('charters.select')!;
      expect(args).toContainEqual(['organization_id', LINK_ORG]);
      expect(args).toContainEqual(['id', REQ_ROW.charter_id]);
    });

    it('C1 FIX — THE anonymous-page cross-tenant leak this closes: even when the maintenance_requests read carries an embedded charter name for a FOREIGN org (the exact shape the OLD `charters!charter_id(name)` embed would still produce for a pre-fix row, since an embed follows the FK regardless of org), the code never reads it — siteName comes ONLY from the org-scoped second query, which correctly finds no row for a charter_id belonging to another org', async () => {
      buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': {
          // Simulates exactly what `charters!charter_id(name)` would still
          // return under the OLD implementation for a charter_id belonging
          // to a DIFFERENT org than `resolved.organizationId` (LINK_ORG) —
          // present on the row as if PostgREST had embedded it, unscoped.
          data: { ...REQ_ROW, charters: { name: 'Some Other Tenant HQ' } },
          error: null,
        },
        'maintenance_request_attachments.select': { data: [], error: null },
        // The org-scoped charters lookup legitimately finds NOTHING for
        // this charter_id under LINK_ORG — it belongs to another org. This
        // is the mechanism that makes the fix work.
        'charters.select': { data: null, error: null },
      });
      const res = await resolveMaintenanceShareToken(TOKEN);
      expect(res!.siteName).toBeNull();
      expect(JSON.stringify(res)).not.toContain('Some Other Tenant HQ');
    });

    it('never queries charters at all when the request has no charter_id', async () => {
      const adminStub = buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': { data: { ...REQ_ROW, charter_id: null }, error: null },
        'maintenance_request_attachments.select': { data: [], error: null },
      });
      const res = await resolveMaintenanceShareToken(TOKEN);
      expect(res!.siteName).toBeNull();
      expect(adminStub.chainArgs.has('charters.select')).toBe(false);
    });
  });

  /**
   * Task 3 brief test 8 / spec §4.2/§12.1. The shipped `fetchValidAttachments`
   * ordered by `sort_order` ALONE — every row defaults `sort_order = 0`, so
   * the tie order between same-sort_order rows rested on unguaranteed
   * Postgres behavior. `created_at` is the new, explicit secondary key; both
   * `.order()` calls are pinned here (chainArgs), in sequence, because this
   * ONE function backs both `resolveMaintenanceShareToken` (the page) and
   * `resolveMaintenanceSharePhoto` (the proxy route) — a wobbling tie order
   * would desync their indices independently, not just within one call.
   */
  describe('fetchValidAttachments ordering tiebreaker (spec §4.2/§12.1)', () => {
    it('orders by sort_order asc THEN created_at asc — chainArgs pins BOTH .order calls, in that sequence', async () => {
      const adminStub = buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': { data: REQ_ROW, error: null },
        'maintenance_request_attachments.select': { data: [], error: null },
      });

      await resolveMaintenanceShareToken(TOKEN);

      const names = adminStub.chains.get('maintenance_request_attachments.select')!;
      const args = adminStub.chainArgs.get('maintenance_request_attachments.select')!;
      const orderIndices = names.reduce<number[]>((acc, n, i) => (n === 'order' ? [...acc, i] : acc), []);
      expect(orderIndices).toHaveLength(2);
      expect(args[orderIndices[0]!]).toEqual(['sort_order', { ascending: true }]);
      expect(args[orderIndices[1]!]).toEqual(['created_at', { ascending: true }]);
    });
  });

  /**
   * Task 3 brief test 9/10 (D2/spec §4.2). `resolution` is gated purely on
   * `resolved_at`; it is null for every request that has never been
   * resolved, and carries the note VERBATIM (no truncation) plus a
   * server-pre-formatted date once resolved — and deliberately NEVER a
   * resolver name (that column isn't even in the select — see the leak
   * guard test below).
   */
  describe('resolution block (D2/spec §4.2)', () => {
    it('a resolved request row (resolved_at + resolution_note) projects { note, resolvedAtDisplay } — the note is a literal round-trip, never truncated or reformatted', async () => {
      buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': {
          data: {
            ...REQ_ROW,
            resolved_at: '2026-08-05T12:00:00Z',
            resolution_note: 'The issue for the leaking roof tile has been resolved.',
          },
          error: null,
        },
        'maintenance_request_attachments.select': { data: [], error: null },
      });
      const res = await resolveMaintenanceShareToken(TOKEN);
      expect(res!.resolution).toEqual({
        note: 'The issue for the leaking roof tile has been resolved.',
        resolvedAtDisplay: 'August 5, 2026',
      });
    });

    it('an unresolved request (resolved_at null) projects resolution: null', async () => {
      buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': { data: { ...REQ_ROW, resolved_at: null, resolution_note: null }, error: null },
        'maintenance_request_attachments.select': { data: [], error: null },
      });
      const res = await resolveMaintenanceShareToken(TOKEN);
      expect(res!.resolution).toBeNull();
    });

    it('MUTATION GUARD (T3-M4) — the resolver name NEVER reaches the projection: resolved_by_name_snapshot is not even selected, so simulating it directly on the row still cannot leak into `resolution` or anywhere else in the response', async () => {
      buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': {
          data: {
            ...REQ_ROW,
            resolved_at: '2026-08-05T12:00:00Z',
            resolution_note: 'Fixed the AC unit.',
            // Simulated future/leaked column — a real row DOES carry this
            // (migration 0317), but resolveMaintenanceShareToken's select
            // never asks for it. If the select ever regressed to `select('*')`
            // or the projection ever spread the raw row, this would surface.
            resolved_by_name_snapshot: 'Jane Q. Manager',
            resolved_by: 'user-jane-uuid',
          },
          error: null,
        },
        'maintenance_request_attachments.select': { data: [], error: null },
      });
      const res = await resolveMaintenanceShareToken(TOKEN);
      expect(res!.resolution).toEqual({ note: 'Fixed the AC unit.', resolvedAtDisplay: 'August 5, 2026' });
      expect(Object.keys(res!.resolution!).sort()).toEqual(['note', 'resolvedAtDisplay']);
      const json = JSON.stringify(res);
      expect(json).not.toContain('Jane Q. Manager');
      expect(json).not.toContain('user-jane-uuid');
    });
  });
});

describe('resolveMaintenanceSharePhoto (the proxy route\'s only data source)', () => {
  const TOKEN = 'f'.repeat(64);
  const LINK_ORG = 'org-from-link';
  const LINK_REQ = 'req-from-link';
  const futureIso = new Date(Date.now() + 30 * DAY_MS).toISOString();
  const pastIso = new Date(Date.now() - DAY_MS).toISOString();
  const ACTIVE_LINK_ROW = {
    maintenance_request_id: LINK_REQ,
    organization_id: LINK_ORG,
    active: true,
    expires_at: futureIso,
  };
  const PHOTO_1 = `${LINK_ORG}/${LINK_REQ}/00000001-0000-4000-8000-000000000001.jpg`;
  const PHOTO_2 = `${LINK_ORG}/${LINK_REQ}/00000002-0000-4000-8000-000000000002.webp`;
  const PHOTO_OK = `${LINK_ORG}/${LINK_REQ}/00000003-0000-4000-8000-000000000003.png`;
  const ATT_ROWS = [
    { storage_path: PHOTO_1, mime_type: 'image/jpeg', safe_filename: 'first.jpg' },
    { storage_path: PHOTO_2, mime_type: 'image/webp', safe_filename: 'second.webp' },
  ];

  it('returns the raw storage path + stored mime type for a valid index', async () => {
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
    });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toEqual({
      storagePath: PHOTO_1,
      mimeType: 'image/jpeg',
      filename: 'first.jpg',
    });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 1)).resolves.toEqual({
      storagePath: PHOTO_2,
      mimeType: 'image/webp',
      filename: 'second.webp',
    });
  });

  it('an out-of-range index -> null (never a wraparound/negative-index lookup)', async () => {
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
    });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 2)).resolves.toBeNull();
    await expect(resolveMaintenanceSharePhoto(TOKEN, 999)).resolves.toBeNull();
  });

  it('a negative or non-integer index -> null before any admin-client call', async () => {
    await expect(resolveMaintenanceSharePhoto(TOKEN, -1)).resolves.toBeNull();
    await expect(resolveMaintenanceSharePhoto(TOKEN, 1.5)).resolves.toBeNull();
    expect(createAdminClientMock).not.toHaveBeenCalled();
  });

  it('an unresolved token (unknown/revoked/expired) -> null, same posture as the page projection', async () => {
    buildAdmin({ 'maintenance_request_share_links.select': { data: null, error: null } });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toBeNull();

    buildAdmin({
      'maintenance_request_share_links.select': { data: { ...ACTIVE_LINK_ROW, active: false }, error: null },
      'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
    });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toBeNull();

    buildAdmin({
      'maintenance_request_share_links.select': { data: { ...ACTIVE_LINK_ROW, expires_at: pastIso }, error: null },
      'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
    });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toBeNull();
  });

  it('index correspondence: a malformed row is filtered out for BOTH functions identically, so the page\'s photos[i] and photo/i always name the same attachment', async () => {
    const rowsWithOneBroken = [
      { storage_path: '', mime_type: 'image/jpeg', safe_filename: 'broken.jpg' },
      { storage_path: PHOTO_OK, mime_type: 'image/png', safe_filename: 'ok.jpg' },
    ];
    buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_request_attachments.select': { data: rowsWithOneBroken, error: null },
    });
    // Index 0 must resolve to 'ok.jpg' (the broken row is filtered OUT, not
    // left as a hole at index 0) — matching resolveMaintenanceShareToken's
    // own m4 test with the identical fixture.
    await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toEqual({
      storagePath: PHOTO_OK,
      mimeType: 'image/png',
      filename: 'ok.jpg',
    });
    await expect(resolveMaintenanceSharePhoto(TOKEN, 1)).resolves.toBeNull();
  });

  it('MUTATION GUARD — the attachments query is scoped by org + request (chainArgs-pinned)', async () => {
    const adminStub = buildAdmin({
      'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
      'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
    });
    await resolveMaintenanceSharePhoto(TOKEN, 0);
    const args = adminStub.chainArgs.get('maintenance_request_attachments.select')!;
    expect(args).toContainEqual(['organization_id', LINK_ORG]);
    expect(args).toContainEqual(['maintenance_request_id', LINK_REQ]);
  });

  // Photo paths are checked against the request's own folder before a photo
  // is served: a row counts only when its path is the shape an upload records
  // for the link's own organization and request,
  // {org}/{request}/{uuid}.{jpg|jpeg|png|webp}.
  describe('photo paths are checked against the request\'s own folder', () => {
    const NAME = '00000009-0000-4000-8000-000000000009';
    it.each([
      ['a different first folder', `org-elsewhere/${LINK_REQ}/${NAME}.jpg`],
      ['a different second folder', `${LINK_ORG}/req-elsewhere/${NAME}.jpg`],
      ['more folders than an upload has', `${LINK_ORG}/${LINK_REQ}/extra/${NAME}.jpg`],
      ['a folder that is not a name', `${LINK_ORG}/./${LINK_REQ}/${NAME}.jpg`],
      ['a name an upload never has', `${LINK_ORG}/${LINK_REQ}/cover.jpg`],
    ])('a row with %s is not a photo of the link, and the others keep their places', async (_what, path) => {
      const rows = [
        ATT_ROWS[0]!,
        { storage_path: path, mime_type: 'image/jpeg', safe_filename: 'other.jpg' },
        ATT_ROWS[1]!,
      ];
      buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_request_attachments.select': { data: rows, error: null },
      });
      await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toMatchObject({ storagePath: PHOTO_1 });
      await expect(resolveMaintenanceSharePhoto(TOKEN, 1)).resolves.toMatchObject({ storagePath: PHOTO_2 });
      await expect(resolveMaintenanceSharePhoto(TOKEN, 2)).resolves.toBeNull();
    });

    it('the page lists the same photos in the same places', async () => {
      const rows = [
        { ...ATT_ROWS[0]!, kind: 'requester' },
        { storage_path: `org-elsewhere/${LINK_REQ}/${NAME}.jpg`, mime_type: 'image/jpeg', safe_filename: 'other.jpg', kind: 'requester' },
        { ...ATT_ROWS[1]!, kind: 'resolution' },
      ];
      buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_requests.select': {
          data: { request_number: 7, subject: 'Door', description: 'Sticks.', created_at: '2026-08-01T00:00:00.000Z', charter_id: null },
          error: null,
        },
        'maintenance_request_attachments.select': { data: rows, error: null },
      });
      const page = await resolveMaintenanceShareToken(TOKEN);
      expect(page!.photos.map((p) => p.filename)).toEqual(['first.jpg', 'second.webp']);
    });

    it('the ids are compared in lowercase, as the database stores them', async () => {
      buildAdmin({
        'maintenance_request_share_links.select': {
          data: { ...ACTIVE_LINK_ROW, organization_id: 'ORG-From-Link', maintenance_request_id: 'REQ-From-Link' },
          error: null,
        },
        'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
      });
      await expect(resolveMaintenanceSharePhoto(TOKEN, 0)).resolves.toMatchObject({ storagePath: PHOTO_1 });
    });

    it('reads at most the rows a request can hold, in the same order', async () => {
      const stub = buildAdmin({
        'maintenance_request_share_links.select': { data: ACTIVE_LINK_ROW, error: null },
        'maintenance_request_attachments.select': { data: ATT_ROWS, error: null },
      });
      await resolveMaintenanceSharePhoto(TOKEN, 0);
      const methods = stub.chains.get('maintenance_request_attachments.select')!;
      const args = stub.chainArgs.get('maintenance_request_attachments.select')!;
      expect(methods.filter((m) => m === 'order')).toHaveLength(2);
      expect(args[methods.indexOf('limit')]).toEqual([MAINTENANCE_PHOTO_ROWS_MAX]);
    });
  });
});

/**
 * Task 6's ONLY photo-URL data source. Unlike every other function in this
 * file, this one is called directly with an admin client instance (the
 * resolution email sender's own `admin` param — server/email/maintenance-
 * resolved.ts) rather than through `createAdminClientMock`, so these tests
 * build a plain `makeSupabaseStub()` and pass its `.client` straight in.
 */
describe('listResolutionProofProxyPhotos (Task 6 — the resolution email\'s photo data source; mig 0330: verifies a THREADED plaintext, never reads a token back)', () => {
  const ORG_ID = 'org-from-email';
  const REQ_ID = 'req-from-email';
  const TOKEN = 'a1'.repeat(32);
  const TOKEN_HASH = createHash('sha256').update(TOKEN).digest('hex');
  const futureIso = new Date(Date.now() + 30 * DAY_MS).toISOString();
  const pastIso = new Date(Date.now() - DAY_MS).toISOString();

  // 5 rows, 3 of kind='resolution', deliberately NOT contiguous — this is
  // what distinguishes "combined-list index" (what /m/<token>/photo/<n>
  // actually expects) from a locally re-filtered "resolution-only index"
  // (T6-M4's mutation target).
  const MIXED_ATTACHMENTS = [
    { storage_path: `${ORG_ID}/${REQ_ID}/00000000-0000-4000-8000-000000000000.jpg`, mime_type: 'image/jpeg', safe_filename: 'requester-0.jpg', kind: 'requester' },
    { storage_path: `${ORG_ID}/${REQ_ID}/00000001-0000-4000-8000-000000000001.jpg`, mime_type: 'image/jpeg', safe_filename: 'resolution-1.jpg', kind: 'resolution' },
    { storage_path: `${ORG_ID}/${REQ_ID}/00000002-0000-4000-8000-000000000002.jpg`, mime_type: 'image/jpeg', safe_filename: 'requester-2.jpg', kind: 'requester' },
    { storage_path: `${ORG_ID}/${REQ_ID}/00000003-0000-4000-8000-000000000003.jpg`, mime_type: 'image/jpeg', safe_filename: 'resolution-3.jpg', kind: 'resolution' },
    { storage_path: `${ORG_ID}/${REQ_ID}/00000004-0000-4000-8000-000000000004.jpg`, mime_type: 'image/jpeg', safe_filename: 'resolution-4.jpg', kind: 'resolution' },
  ];

  it('no threaded token -> null without a single query (nothing usable to verify)', async () => {
    const stub = makeSupabaseStub({});
    const res = await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, null);
    expect(res).toBeNull();
    expect(stub.chainArgs.has('maintenance_request_share_links.select')).toBe(false);
  });

  it('no matching link row (revoked, or rotated since the mint) -> null, never touches the attachments table', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: null, error: null },
    });
    const res = await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    expect(res).toBeNull();
    expect(stub.chainArgs.has('maintenance_request_attachments.select')).toBe(false);
  });

  it('SECURITY PROPERTY (MED-26 b/c) — verifies the threaded plaintext by token_hash = sha256(plaintext), scoped org + request + active; the plaintext itself is never a filter value', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: { expires_at: futureIso }, error: null },
      'maintenance_request_attachments.select': { data: MIXED_ATTACHMENTS, error: null },
    });
    await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    const args = stub.chainArgs.get('maintenance_request_share_links.select')!;
    expect(args).toContainEqual(['organization_id', ORG_ID]);
    expect(args).toContainEqual(['maintenance_request_id', REQ_ID]);
    expect(args).toContainEqual(['active', true]);
    expect(args).toContainEqual(['token_hash', TOKEN_HASH]);
    expect(args).not.toContainEqual(['token', TOKEN]);
    expect(args).not.toContainEqual(['token_hash', TOKEN]);
  });

  it('an expired link -> null (never a live token handed back)', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: { expires_at: pastIso }, error: null },
      'maintenance_request_attachments.select': { data: MIXED_ATTACHMENTS, error: null },
    });
    const res = await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    expect(res).toBeNull();
  });

  it('a whole-query attachments error -> null (never silently zero entries)', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: { expires_at: futureIso }, error: null },
      'maintenance_request_attachments.select': { data: null, error: { message: 'connection reset' } },
    });
    const res = await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    expect(res).toBeNull();
  });

  it('an active unexpired link + mixed-kind rows -> the THREADED token echoed back and ONLY the resolution rows, at their COMBINED-list indices (not a re-filtered 0/1/2)', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: { expires_at: futureIso }, error: null },
      'maintenance_request_attachments.select': { data: MIXED_ATTACHMENTS, error: null },
    });
    const res = await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    expect(res).toEqual({
      token: TOKEN,
      entries: [
        { index: 1, filename: 'resolution-1.jpg' },
        { index: 3, filename: 'resolution-3.jpg' },
        { index: 4, filename: 'resolution-4.jpg' },
      ],
    });
  });

  it('no kind=\'resolution\' rows -> a real link but an empty entries array (not null — the link itself is still usable)', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: { expires_at: futureIso }, error: null },
      'maintenance_request_attachments.select': {
        data: [{ storage_path: `${ORG_ID}/${REQ_ID}/00000000-0000-4000-8000-000000000000.jpg`, mime_type: 'image/jpeg', safe_filename: 'requester-0.jpg', kind: 'requester' }],
        error: null,
      },
    });
    const res = await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    expect(res).toEqual({ token: TOKEN, entries: [] });
  });

  it('reuses the SAME fetchValidAttachments ordering funnel — both .order calls are pinned, in sequence, same as resolveMaintenanceShareToken', async () => {
    const stub = makeSupabaseStub({
      'maintenance_request_share_links.select': { data: { expires_at: futureIso }, error: null },
      'maintenance_request_attachments.select': { data: MIXED_ATTACHMENTS, error: null },
    });
    await listResolutionProofProxyPhotos(stub.client, ORG_ID, REQ_ID, TOKEN);
    const names = stub.chains.get('maintenance_request_attachments.select')!;
    const args = stub.chainArgs.get('maintenance_request_attachments.select')!;
    const orderIndices = names.reduce<number[]>((acc, n, i) => (n === 'order' ? [...acc, i] : acc), []);
    expect(orderIndices).toHaveLength(2);
    expect(args[orderIndices[0]!]).toEqual(['sort_order', { ascending: true }]);
    expect(args[orderIndices[1]!]).toEqual(['created_at', { ascending: true }]);
  });
});

/**
 * The authenticator answer: issueLink refuses with the answer assertPermission
 * gives (mfaGateError) when the organization's policy requires an
 * authenticator and the session has not satisfied it, on the requester's own
 * request as on a manager's, before it reads or writes anything.
 */
describe('issueLink gives the authenticator answer first', () => {
  const OWN_REQUEST = {
    'maintenance_requests.select': {
      data: { id: REQ_ID, requester_user_id: 'user-test' },
      error: null,
    },
  };
  const LINK_WRITES = {
    'maintenance_request_share_links.update': { data: null, error: null },
    'maintenance_request_share_links.insert': { data: null, error: null },
  };

  it.each([
    ['the requester of their own request', new Set(['maintenance_requests:submit'])],
    ['a manager', new Set(['maintenance_requests:manage'])],
  ])(
    '%s, required and not satisfied: mfa_required, nothing read or written',
    async (_who, permissions) => {
      const { stub, ctx } = build(OWN_REQUEST, {
        permissions,
        mfaRequired: true,
        mfaSatisfied: false,
      });
      const adminStub = buildAdmin(LINK_WRITES);
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({
        code: 'forbidden',
        details: { reason: 'mfa_required' },
      });
      expect(stub.fromCalls).toEqual([]);
      expect(adminStub.fromCalls).toEqual([]);
      expect(audit).not.toHaveBeenCalled();
    },
  );

  it('the requester of their own request, required and satisfied: a link is made', async () => {
    const { ctx } = build(OWN_REQUEST, {
      permissions: new Set(['maintenance_requests:submit']),
      mfaRequired: true,
      mfaSatisfied: true,
    });
    const adminStub = buildAdmin(LINK_WRITES);
    const res = await new MaintenanceShareLinksService(ctx).issueLink(REQ_ID);
    expect(res.token).toMatch(/^[0-9a-f]{64}$/);
    expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeDefined();
  });
});

describe('review round 2 (2026-11-30)', () => {
  const WITH_PHOTOS = {
    'maintenance_requests.select': { data: { id: REQ_ID, requester_user_id: null }, error: null },
    'maintenance_request_attachments.select': { data: null, error: null, count: 1 },
  };
  const SWITCHED_OFF = {
    'organization_modules.select': { data: { settings: { includeShareLinksInEmail: false } }, error: null },
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('ruling 1 — resolve() never ends a live link', () => {
    it('reviewer probe, adapted to the path resolve() now takes: a live link made under another service key is kept untouched, and the email goes without photo links', async () => {
      const tokenA = deriveShareToken(shareLinkKey('probe-value-a'), {
        organizationId: ORG_ID,
        maintenanceRequestId: REQ_ID,
        linkId: LINK_ID,
      })!;
      h.env.SUPABASE_SERVICE_ROLE_KEY = 'probe-value-b';
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(
        linkReads({ id: LINK_ID, token_hash: hashShareToken(tokenA), expires_at: new Date(NOW + 100 * DAY_MS).toISOString() }),
      );
      await expect(new MaintenanceShareLinksService(ctx).linkForResolvedEmail(REQ_ID)).resolves.toBeNull();
      expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
      expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
    });

    it('an older random-token live link: kept, null', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(linkReads(legacyRow(new Date(NOW + 60 * DAY_MS).toISOString())));
      await expect(new MaintenanceShareLinksService(ctx).linkForResolvedEmail(REQ_ID)).resolves.toBeNull();
      expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
    });

    it('a live link it can make again is reused as is (same token, same end)', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const end = new Date(NOW + 60 * DAY_MS).toISOString();
      const { token, row } = rebuildableRow(end);
      buildAdmin(linkReads(row));
      await expect(new MaintenanceShareLinksService(ctx).linkForResolvedEmail(REQ_ID)).resolves.toMatchObject({
        token,
        expiresAt: end,
      });
    });

    it('no link at all: one is made (audited with reason "resolve")', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin();
      const res = await new MaintenanceShareLinksService(ctx).linkForResolvedEmail(REQ_ID);
      expect(res?.token).toMatch(/^[0-9a-f]{64}$/);
      expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeDefined();
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ extra: expect.objectContaining({ reason: 'resolve' }) }),
        ctx,
      );
    });

    it('after a manager revoke, or with links switched off: null, nothing written', async () => {
      const { ctx } = build(WITH_PHOTOS);
      let adminStub = buildAdmin(linkReads(null, REVOKED_NEWEST));
      await expect(new MaintenanceShareLinksService(ctx).linkForResolvedEmail(REQ_ID)).resolves.toBeNull();
      expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();

      const { ctx: off } = build({ ...WITH_PHOTOS, ...SWITCHED_OFF });
      adminStub = buildAdmin();
      await expect(new MaintenanceShareLinksService(off).linkForResolvedEmail(REQ_ID)).resolves.toBeNull();
      expect(adminStub.fromCalls).toEqual([]);
    });

    it('the hourly creation limit is checked BEFORE anything is ended: an over-limit Replace changes nothing', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 61, resetAt: 0 });
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(linkReads(legacyRow(new Date(NOW + 60 * DAY_MS).toISOString())));
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'conflict' });
      expect(adminStub.chainArgs.get('maintenance_request_share_links.update')).toBeUndefined();
      expect(adminStub.chainArgs.get('maintenance_request_share_links.insert')).toBeUndefined();
    });
  });

  describe('ruling 2 — a revoke cannot be undone by a concurrent draft-open', () => {
    it("reviewer probe: the newest row reads as live but cannot be made again (the reviewer's interleaving) — no insert, null", async () => {
      const { ctx } = build(WITH_PHOTOS);
      const inserts: unknown[] = [];
      buildAdmin({
        'maintenance_request_share_links.select': (call: MockCall) =>
          call.methods.includes('order')
            ? { data: { active: true, revoked_at: null }, error: null }
            : { data: null, error: null },
        'maintenance_request_share_links.insert': (call: MockCall) => {
          inserts.push(call.args);
          return { data: null, error: null };
        },
      });
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      expect(inserts).toHaveLength(0);
    });

    it('a revoke that lands after our read and before our insert: our new row is ended AS REVOKED (the marker holds), no link is handed out, nothing audited', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(
        linkReads(null, { id: LINK_ID, active: false, revoked_at: null }, [
          { id: OTHER_LINK_ID, revoked_at: NOW_ISO },
          { id: LINK_ID, revoked_at: null },
        ]),
      );
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<string, unknown>;
      const lateCheck = adminStub.chainArgsAll
        .get('maintenance_request_share_links.select')!
        .find((args) => args.some((a) => a[0] === 'id' && a[1] === insert.id))!;
      expect(lateCheck).toContainEqual(['id', insert.id]);
      const undo = adminStub.chainArgs.get('maintenance_request_share_links.update')!;
      expect(undo[0]).toEqual([{ active: false, revoked_at: NOW_ISO }]);
      expect(undo).toContainEqual(['id', insert.id]);
      expect(audit).not.toHaveBeenCalled();
    });

    it('the same on the explicit press: refused (conflict), our row ended as revoked', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(linkReads(null, null, [{ id: OTHER_LINK_ID, revoked_at: NOW_ISO }]));
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'conflict' });
      expect(adminStub.chainArgs.get('maintenance_request_share_links.update')![0]).toEqual([
        { active: false, revoked_at: NOW_ISO },
      ]);
    });
  });

  describe('round 3 item 7 — the late-revoke check compares no clocks', () => {
    const BEFORE = { id: LINK_ID, token_hash: 'x', expires_at: NOW_ISO, active: false, revoked_at: null };
    it('the late-revoke read filters on no time at all: only the database order of rows decides', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(linkReads(null, { id: LINK_ID, active: false, revoked_at: null }, []));
      await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);
      const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<string, unknown>;
      const lateCheck = adminStub.chainArgsAll
        .get('maintenance_request_share_links.select')!
        .find((args) => args.some((a) => a[0] === 'id' && a[1] === insert.id))!;
      expect(lateCheck.some((a) => a[0] === 'revoked_at' || a[0] === 'created_at' && typeof a[1] === 'string')).toBe(false);
    });
    it('a revoke on a row older than the one we read is history, not late', () => {
      expect(lateRevokeSince([{ id: LINK_ID, revoked_at: null }, { id: OTHER_LINK_ID, revoked_at: NOW_ISO }], BEFORE)).toBe(false);
    });
    it('a revoke on a newer row, or on our read row since our read, is late', () => {
      expect(lateRevokeSince([{ id: OTHER_LINK_ID, revoked_at: NOW_ISO }, { id: LINK_ID, revoked_at: null }], BEFORE)).toBe(true);
      expect(lateRevokeSince([{ id: LINK_ID, revoked_at: NOW_ISO }], BEFORE)).toBe(true);
    });
    it('a revoke our read already saw (restore after a revoke) is not late', () => {
      expect(lateRevokeSince([{ id: LINK_ID, revoked_at: NOW_ISO }], { ...BEFORE, revoked_at: NOW_ISO })).toBe(false);
    });
    it('no row at our read: any revoked row is late; the read row outside the window counts as late', () => {
      expect(lateRevokeSince([{ id: OTHER_LINK_ID, revoked_at: NOW_ISO }], null)).toBe(true);
      expect(lateRevokeSince([], null)).toBe(false);
      const many = Array.from({ length: 20 }, (_, i) => ({ id: `row-${i}`, revoked_at: null }));
      expect(lateRevokeSince(many, BEFORE)).toBe(true);
    });
  });

  describe('round 3 item 1 — an error after the insert never leaves the new row live', () => {
    function erroringReads(newest: unknown) {
      return {
        'maintenance_request_share_links.select': (call: MockCall) =>
          call.methods.includes('neq')
            ? { data: null, error: { message: 'upstream' } }
            : { data: newest, error: null },
      };
    }
    it('the late-revoke read errors: our row is ended as revoked, the draft gets no link, nothing audited', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const adminStub = buildAdmin(erroringReads(null));
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<string, unknown>;
      const end = adminStub.chainArgs.get('maintenance_request_share_links.update')!;
      expect(end[0]).toEqual([{ active: false, revoked_at: NOW_ISO }]);
      expect(end).toContainEqual(['id', insert.id]);
      expect(audit).not.toHaveBeenCalled();
      expect(reportError).not.toHaveBeenCalled();
    });
    it('the same on the explicit press: refused, never handed out', async () => {
      const { ctx } = build(WITH_PHOTOS);
      buildAdmin(erroringReads(null));
      await expect(new MaintenanceShareLinksService(ctx).issueLink(REQ_ID)).rejects.toMatchObject({ code: 'internal_error' });
      expect(audit).not.toHaveBeenCalled();
    });
    it('the read AND both tries to end our row error: no link, and a report that names the request but never the token or address', async () => {
      const { ctx } = build(WITH_PHOTOS);
      let ends = 0;
      const adminStub = buildAdmin({
        ...erroringReads(null),
        'maintenance_request_share_links.update': () => {
          ends += 1;
          return { data: null, error: { message: 'upstream' } };
        },
      });
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      expect(ends).toBe(2);
      expect(reportError).toHaveBeenCalledTimes(1);
      const [, context] = vi.mocked(reportError).mock.calls[0]!;
      expect(context.extra).toEqual({ maintenance_request_id: REQ_ID });
      const insert = adminStub.chainArgs.get('maintenance_request_share_links.insert')![0]![0] as Record<string, unknown>;
      const reported = JSON.stringify(vi.mocked(reportError).mock.calls[0]);
      expect(reported).not.toContain(String(insert.token_hash));
      expect(reported).not.toContain('/m/');
      expect(reported).not.toMatch(/[0-9a-f]{64}/);
    });
    it('a late revoke is found but ending our row errors: tried again, then reported by request; no link', async () => {
      const { ctx } = build(WITH_PHOTOS);
      let ends = 0;
      buildAdmin({
        ...linkReads(null, null, [{ id: OTHER_LINK_ID, revoked_at: NOW_ISO }]),
        'maintenance_request_share_links.update': () => {
          ends += 1;
          return { data: null, error: { message: 'upstream' } };
        },
      });
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      expect(ends).toBe(2);
      expect(vi.mocked(reportError).mock.calls[0]![1].extra).toEqual({ maintenance_request_id: REQ_ID });
      expect(audit).not.toHaveBeenCalled();
    });
    it('the first try to end our row errors and the second works: no report', async () => {
      const { ctx } = build(WITH_PHOTOS);
      let ends = 0;
      buildAdmin({
        ...erroringReads(null),
        'maintenance_request_share_links.update': () => {
          ends += 1;
          return ends === 1 ? { data: null, error: { message: 'upstream' } } : { data: null, error: null };
        },
      });
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      expect(ends).toBe(2);
      expect(reportError).not.toHaveBeenCalled();
    });
  });

  describe('round 3 item 4 — a manager can revoke while links are switched off', () => {
    it('revoke ends the live link and audits it with the switch OFF; making one stays refused', async () => {
      const { ctx } = build({ ...WITH_PHOTOS, ...SWITCHED_OFF }, { role: 'admin' });
      const adminStub = buildAdmin({ 'maintenance_request_share_links.update': { data: { id: LINK_ID }, error: null } });
      await new MaintenanceShareLinksService(ctx).revoke(REQ_ID);
      expect(adminStub.chainArgs.get('maintenance_request_share_links.update')![0]![0]).toMatchObject({ active: false });
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'maintenance_request.share_link_revoked' }),
        expect.anything(),
      );
      await expect(
        new MaintenanceShareLinksService(ctx).issueLink(REQ_ID, { restoreAfterRevoke: true }),
      ).rejects.toMatchObject({ code: 'conflict' });
    });
  });

  describe('round 3 item 6 — two revokes at once', () => {
    it('the revoke that loses (its update finds no live row) answers not_found, never a server error', async () => {
      const { ctx } = build({}, { role: 'admin' });
      buildAdmin({ 'maintenance_request_share_links.update': { data: null, error: null } });
      await expect(new MaintenanceShareLinksService(ctx).revoke(REQ_ID)).rejects.toMatchObject({ code: 'not_found' });
      expect(audit).not.toHaveBeenCalled();
    });
  });

  describe("ruling 3b — the organization's off switch holds on every path that makes a link", () => {
    it('reviewer probe: issueLink (card button, POST share-link) refuses with links switched off, and never touches the link table', async () => {
      const { ctx } = build({ ...WITH_PHOTOS, ...SWITCHED_OFF });
      const adminStub = buildAdmin();
      await expect(
        new MaintenanceShareLinksService(ctx).issueLink(REQ_ID, { restoreAfterRevoke: true }),
      ).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/switched off/) });
      expect(adminStub.fromCalls).toEqual([]);
    });
  });

  describe('ruling 6 — a per-person limit on draft-link calls, handing out an existing address included', () => {
    it('over 120 calls an hour: null (fail closed) before the link table is read, even with a live link', async () => {
      vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 121, resetAt: 0 });
      const { ctx } = build(WITH_PHOTOS);
      const { row } = rebuildableRow(new Date(NOW + 60 * DAY_MS).toISOString());
      const adminStub = buildAdmin(linkReads(row));
      await expect(new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID)).resolves.toBeNull();
      expect(checkRateLimit).toHaveBeenCalledWith(`maintenance:draft-link:${ctx.userId}`, 120, 60 * 60 * 1000, 'closed');
      expect(adminStub.fromCalls).toEqual([]);
    });

    it('reusing a live address counts against the call limit but makes no audit row', async () => {
      const { ctx } = build(WITH_PHOTOS);
      const { row } = rebuildableRow(new Date(NOW + 60 * DAY_MS).toISOString());
      buildAdmin(linkReads(row));
      await new MaintenanceShareLinksService(ctx).ensureDraftLink(REQ_ID);
      expect(checkRateLimit).toHaveBeenCalledTimes(1);
      expect(audit).not.toHaveBeenCalled();
    });
  });
});
