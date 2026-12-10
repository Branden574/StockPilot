import { beforeEach, describe, expect, it, vi } from 'vitest';

import { COUNT_START_MANAGER_ONLY_COPY, type ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { ServiceError } from '@/server/services/context';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { GET } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn() }));
vi.mock('@/server/services/cycle-counts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/cycle-counts')>()),
  CycleCountsService: vi.fn(),
}));

const WH = '0f140000-0000-4000-8000-0000000000a1';

function buildCtx() {
  const stub = makeSupabaseStub({});
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'manager' as const,
    supabase: stub.client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['cycle_counts', 'books']),
  };
}

function get(query: string) {
  return new Request(`https://test.local/api/v1/cycle-counts/filter-preview${query}`, {
    method: 'GET',
  }) as unknown as Parameters<typeof GET>[0];
}

const PAGE = {
  total: 3,
  books: 1,
  items: 2,
  offset: 0,
  pageSize: 25,
  maxOffset: 100000,
  rows: [{ id: 'i-1', name: 'Algebra Workbook', sku: 'BK-ALG', itemType: 'book', quantityOnHand: 4, location: null }],
};

function mockService(
  over: Partial<{ assertMayPreviewFilter: (...a: unknown[]) => unknown; previewFilter: (...a: unknown[]) => unknown }> = {},
) {
  const assertMayPreviewFilter = vi.fn(over.assertMayPreviewFilter ?? (async () => undefined));
  const previewFilter = vi.fn(over.previewFilter ?? (async () => PAGE));
  vi.mocked(CycleCountsService).mockImplementation(function () {
    return { assertMayPreviewFilter, previewFilter } as unknown as InstanceType<typeof CycleCountsService>;
  });
  return { assertMayPreviewFilter, previewFilter };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, resetAt: Date.now() + 60_000 });
});

describe('GET /api/v1/cycle-counts/filter-preview', () => {
  it('401 without a session', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=10`));
    expect(res.status).toBe(401);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it('answers one page, echoes the organization and is never cached', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const svc = mockService();
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=10&offset=25`));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ organizationId: 'org-1', ...PAGE });
    expect(svc.previewFilter).toHaveBeenCalledWith({ warehouseId: WH, types: 'both', below: 10, offset: 25 });
    expect(checkRateLimit).toHaveBeenCalledWith('cycle-count-filter-preview:u-1', 120, 60_000);
  });

  it('reads no threshold as any quantity and no offset as 0', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const svc = mockService();
    await GET(get(`?warehouseId=${WH}&types=books`));
    expect(svc.previewFilter).toHaveBeenCalledWith({ warehouseId: WH, types: 'books', below: null, offset: 0 });
  });

  it.each([
    ['no warehouse', '?types=both'],
    ['a warehouse that is not an id', '?warehouseId=warehouse-a&types=both'],
    ['an unknown type', `?warehouseId=${WH}&types=assets`],
    ['a threshold of 0', `?warehouseId=${WH}&types=both&below=0`],
    ['a threshold over 1,000,000', `?warehouseId=${WH}&types=both&below=1000001`],
    ['a fractional threshold', `?warehouseId=${WH}&types=both&below=9.5`],
    ['text as threshold', `?warehouseId=${WH}&types=both&below=abc`],
    ['a negative offset', `?warehouseId=${WH}&types=both&offset=-1`],
    ['an offset past the preview', `?warehouseId=${WH}&types=both&offset=100001`],
  ])('400 for %s, spending nothing', async (_name, q) => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const svc = mockService();
    const res = await GET(get(q));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(svc.previewFilter).not.toHaveBeenCalled();
  });

  it('a threshold error says the core sentence', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    mockService();
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=abc`));
    expect((await res.json()).message).toBe('Enter a whole number from 1 to 1,000,000.');
  });

  it('a refused caller spends no rate limit', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce({ ...buildCtx(), role: 'staff' as never });
    const svc = mockService({
      assertMayPreviewFilter: async () => {
        throw new ServiceError('forbidden', COUNT_START_MANAGER_ONLY_COPY);
      },
    });
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=10`));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe(COUNT_START_MANAGER_ONLY_COPY);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(svc.previewFilter).not.toHaveBeenCalled();
  });

  it('checks the caller (types and warehouse included) before the limit', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const order: string[] = [];
    mockService({
      assertMayPreviewFilter: async () => {
        order.push('check');
      },
      previewFilter: async () => {
        order.push('read');
        return PAGE;
      },
    });
    vi.mocked(checkRateLimit).mockImplementationOnce(async () => {
      order.push('limit');
      return { allowed: true, count: 1, resetAt: Date.now() + 60_000 };
    });
    await GET(get(`?warehouseId=${WH}&types=books&below=5`));
    expect(order).toEqual(['check', 'limit', 'read']);
  });

  it('429 with Retry-After past the limit, reading nothing', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const svc = mockService();
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, count: 121, resetAt: Date.now() + 30_000 });
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=10`));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
    expect((await res.json()).error).toBe('rate_limited');
    expect(svc.previewFilter).not.toHaveBeenCalled();
  });

  it('a service refusal keeps its status', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    mockService({
      previewFilter: async () => {
        throw new ServiceError('forbidden', 'You cannot count that warehouse.');
      },
    });
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=10`));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toBe('You cannot count that warehouse.');
  });

  it('a preview that ran out of time is a retryable 503 of its own, never "still starting"', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    mockService({
      previewFilter: async () => {
        throw new ServiceError('internal_error', 'cycle_count_filter_preview_busy (57014): canceled', {
          retryable: true,
          reason: 'preview_busy',
        });
      },
    });
    const res = await GET(get(`?warehouseId=${WH}&types=both&below=10`));
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    const body = await res.json();
    expect(body).toEqual({
      error: 'preview_busy',
      message: 'The preview took too long to load. Wait a moment, then try again.',
      details: { retryable: true },
    });
    expect(body.message).not.toMatch(/starting/);
  });
});
