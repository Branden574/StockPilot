import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';

import { GET } from './route';

/**
 * GET /api/v1/stock-operations/quick-adjust/[operationId] (F11-4, migration 0630).
 * The caller's own record of an operation id: none, or applied with the time.
 * Nothing else is answered. Membership only (no permission or warehouse gate),
 * rate limited, organization from the request context, never cached.
 */
vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

const OP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const rpc = vi.fn();

function ctx(extra: Record<string, unknown> = {}) {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'viewer' as const,
    permissions: new Set<string>(),
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<never>(),
    supabase: { rpc } as never,
    ...extra,
  };
}

async function get(id = OP) {
  const res = await GET(new NextRequest(`http://localhost/api/v1/stock-operations/quick-adjust/${id}`), {
    params: Promise.resolve({ operationId: id }),
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset();
  vi.mocked(withApiContext).mockResolvedValue(ctx() as never);
});

describe('GET stock operation status', () => {
  it('answers none, with the organization, and nothing else', async () => {
    rpc.mockResolvedValue({ data: { outcome: 'none' }, error: null });
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ organizationId: 'org-1', outcome: 'none' });
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });

  it('answers applied with the time only: no item, no quantity, even if the database sent more', async () => {
    rpc.mockResolvedValue({
      data: { outcome: 'applied', applied_at: '2026-12-15T10:00:00Z', item_id: 'x', quantity_on_hand: 4 },
      error: null,
    });
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ organizationId: 'org-1', outcome: 'applied', appliedAt: '2026-12-15T10:00:00Z' });
  });

  it('asks the database for the caller’s organization and this id, and takes no permission', async () => {
    rpc.mockResolvedValue({ data: { outcome: 'none' }, error: null });
    // a viewer with no permissions at all still gets an answer (membership only)
    const r = await get();
    expect(r.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('stock_operation_status', {
      p_organization_id: 'org-1',
      p_operation_type: 'quick_adjust',
      p_operation_id: OP,
    });
  });

  it('signed out is a 401, with nothing read', async () => {
    vi.mocked(withApiContext).mockResolvedValue(null as never);
    const r = await get();
    expect(r.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('is rate limited per user, 60 a minute, with the organization named', async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, resetAt: Date.now() + 30_000 } as never);
    const r = await get();
    expect(r.status).toBe(429);
    expect(vi.mocked(checkRateLimit)).toHaveBeenCalledWith('stock-operation-status:u-1', 60, 60_000);
    expect(r.body.organizationId).toBe('org-1');
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('refuses an id that is not a uuid (400), reading nothing', async () => {
    const r = await get('not-a-uuid');
    expect(r.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('the function missing is a 503 "unavailable" (unknown, never none)', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'no function' } });
    const r = await get();
    expect(r.status).toBe(503);
    expect(r.body.error).toBe('unavailable');
    expect(r.body).not.toHaveProperty('outcome');
  });

  it('any other database error is a 500 that names no database text', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'secret table text' } });
    const r = await get();
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('secret');
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
