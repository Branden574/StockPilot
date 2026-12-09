import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { ServiceError } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';

import { POST } from './route';

// POST /api/v1/items/<id>/archive: the phone's Archive, the sibling of
// /restore. It must go through InventoryService.bulkUpdate (the web's archive
// path and its stock guard), never a second archive implementation.

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: 0 })),
}));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryList: vi.fn() }));

const ITEM = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const params = Promise.resolve({ id: ITEM });

function request(body?: unknown) {
  return new Request(`https://test.local/api/v1/items/${ITEM}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as unknown as Parameters<typeof POST>[0];
}

function signIn(role: 'manager' | 'staff' | 'viewer' = 'manager') {
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    supabase: {} as never,
    permissions: undefined,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<string>(),
  } as never);
}

let bulkUpdate: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  signIn();
  bulkUpdate = vi
    .spyOn(InventoryService.prototype, 'bulkUpdate')
    .mockResolvedValue({ ok: 1, failed: 0 } as never);
});

describe('POST /api/v1/items/[id]/archive', () => {
  it('archives through the same bulkUpdate the web uses, with no stock acknowledgement by default', async () => {
    const res = await POST(request(), { params });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(bulkUpdate).toHaveBeenCalledOnce();
    expect(bulkUpdate).toHaveBeenCalledWith({ ids: [ITEM], op: { kind: 'archive' } });
    expect(revalidateInventoryList).toHaveBeenCalledWith('org-1');
  });

  it('passes the person\'s "Archive anyway" through as acknowledgeStock, and nothing else', async () => {
    const res = await POST(request({ acknowledgeStock: true, ids: ['other'] }), { params });
    expect(res.status).toBe(200);
    expect(bulkUpdate).toHaveBeenCalledWith({
      ids: [ITEM],
      op: { kind: 'archive' },
      acknowledgeStock: true,
    });
  });

  it('answers the stock guard with the service\'s own sentence and a validation_error the phone can offer the override on', async () => {
    bulkUpdate.mockRejectedValueOnce(
      new ServiceError('validation_error', 'This item still has 4 on hand.'),
    );
    const res = await POST(request(), { params });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(body.message).toBe('This item still has 4 on hand.');
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('refuses a member without items:update before touching the service', async () => {
    signIn('viewer');
    const res = await POST(request(), { params });
    expect(res.status).toBe(403);
    expect(bulkUpdate).not.toHaveBeenCalled();
  });

  it('is 404 when nothing was archived (not found, or a warehouse the member cannot write to)', async () => {
    bulkUpdate.mockResolvedValueOnce({ ok: 0, failed: 1 } as never);
    const res = await POST(request(), { params });
    expect(res.status).toBe(404);
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('is signed out without a token, and rejects a malformed id', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null as never);
    expect((await POST(request(), { params })).status).toBe(401);
    const bad = await POST(request(), { params: Promise.resolve({ id: 'nope' }) });
    expect(bad.status).toBe(400);
  });
});
