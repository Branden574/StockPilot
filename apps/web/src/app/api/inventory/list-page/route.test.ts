import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { KEYSET_START_AGAIN_TEXT, KeysetCursorRefusedError, KeysetUnavailableError } from '@/lib/inventory/keyset-read';
import { getActiveWarehouseFilterFor } from '@/lib/warehouse-filter';
import { makeSupabaseStub } from '@/test/supabase-mock';

// Security invariant: POST /api/inventory/list-page (F11-6 step b): every input is validated, the member's own context reads, a
// refused cursor is a plain 400 and a missing function a 503, never an error screen; nothing the request says
// widens what the member may read (scope and row level security come from the session).

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock('@/lib/warehouse-filter', () => ({ getActiveWarehouseFilterFor: vi.fn() }));
const readKeysetPageRows = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/lib/keyset-page', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/lib/keyset-page')>();
  return { ...actual, readKeysetPageRows };
});

import { POST } from './route';

function ctxFor(org: string, userId: string, role: 'admin' | 'viewer' | 'staff') {
  return {
    organizationId: org,
    userId,
    role,
    supabase: makeSupabaseStub({}).client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
  };
}
const req = (body: unknown) =>
  new Request('https://test.local/api/inventory/list-page', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];

const OK = { view: 'items', sort: 'name_asc', cursor: 'c1', filters: { q: 'jacket' } };
const PAGE = { mode: 'units', ceiling: 10000, total: 1, next: null, rows: [], trends: {}, elsewhereUnavailable: false };

beforeEach(() => {
  vi.mocked(withApiContext).mockReset();
  readKeysetPageRows.mockReset();
  vi.mocked(withApiContext).mockResolvedValue(ctxFor('org-1', 'u-1', 'admin') as never);
  readKeysetPageRows.mockResolvedValue(PAGE);
  vi.mocked(getActiveWarehouseFilterFor).mockResolvedValue('wh-chosen');
});

describe('validation: 400 before anything is read', () => {
  it.each([
    ['a sort not on the list', { ...OK, sort: 'created_desc' }],
    ['a made-up sort', { ...OK, sort: 'name; drop table' }],
    ['a view that is neither', { ...OK, view: 'assets' }],
    ['a cursor past 1,024 characters', { ...OK, cursor: 'x'.repeat(1025) }],
    ['an empty cursor', { ...OK, cursor: '' }],
    ['a key the request does not name', { ...OK, units: 500 }],
    ['a filter key that is not named', { ...OK, filters: { organization_id: 'o' } }],
    ['a category that is not an id', { ...OK, filters: { categoryIds: ['not-an-id'] } }],
    ['more than 100 ids', { ...OK, filters: { categoryIds: Array.from({ length: 101 }, () => '11111111-1111-4111-8111-111111111111') } }],
    ['a search past 200 characters', { ...OK, filters: { q: 'a'.repeat(201) } }],
    ['a status that is not one', { ...OK, filters: { status: 'deleted' } }],
    ['no filters object', { view: 'items', sort: 'name_asc', cursor: null }],
  ])('refuses %s', async (_n, body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
    expect(readKeysetPageRows).not.toHaveBeenCalled();
  });

  it('refuses a body that is not JSON', async () => {
    expect((await POST(req('{nope'))).status).toBe(400);
    expect(readKeysetPageRows).not.toHaveBeenCalled();
  });
});

describe('the read', () => {
  it('reads with the member\'s own context, the closed sort, the cursor and the server-chosen warehouse', async () => {
    const res = await POST(req(OK));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual(PAGE);
    const args = readKeysetPageRows.mock.calls[0]![0];
    expect(args.ctx.organizationId).toBe('org-1');
    expect(args.sort).toBe('name_asc');
    expect(args.cursor).toBe('c1');
    expect(args.view).toBe('items');
    expect(args.viewFilters).toMatchObject({ q: 'jacket', itemType: 'product', warehouseId: 'wh-chosen' });
    // page size is not the caller's to choose
    expect(args.units).toBeUndefined();
    expect(args.rows).toBeUndefined();
  });

  it('a cursor taken by one member and replayed by a member of another organization is read in THEIR context', async () => {
    const cursor = 'cursor-made-for-member-one';
    vi.mocked(withApiContext).mockResolvedValue(ctxFor('org-1', 'member-one', 'admin') as never);
    await POST(req({ ...OK, cursor }));
    vi.mocked(withApiContext).mockResolvedValue(ctxFor('org-2', 'member-two', 'viewer') as never);
    await POST(req({ ...OK, cursor }));
    const [first, second] = readKeysetPageRows.mock.calls.map((c) => c[0]);
    expect(first.ctx.organizationId).toBe('org-1');
    expect(second.ctx.organizationId).toBe('org-2');
    expect(second.ctx.userId).toBe('member-two');
    expect(second.ctx.role).toBe('viewer');
    // the cursor is passed on as it is: it carries no scope, so nothing of member one rides along
    expect(second.cursor).toBe(cursor);
  });

  it('a signed-out caller is answered, nothing is read', async () => {
    vi.mocked(withApiContext).mockResolvedValue(null as never);
    const res = await POST(req(OK));
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(500);
    expect(readKeysetPageRows).not.toHaveBeenCalled();
  });
});

describe('what a refusal looks like', () => {
  it('a refused cursor is a 400 with the plain words to start again, not an error screen', async () => {
    readKeysetPageRows.mockRejectedValue(new KeysetCursorRefusedError('start_again'));
    const res = await POST(req(OK));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'cursor_refused', message: KEYSET_START_AGAIN_TEXT });
  });

  it('a missing function is a 503 "reload" with one log line', async () => {
    readKeysetPageRows.mockRejectedValue(new KeysetUnavailableError('gone'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(req(OK));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('unavailable');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
