import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { ServiceError } from '@/server/services/context';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: vi.fn(),
}));

vi.mock('@/server/services/cycle-counts', () => ({
  CycleCountsService: vi.fn(),
}));

function buildCtx() {
  const stub = makeSupabaseStub({});
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'manager' as const,
    supabase: stub.client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    // Grandfathered org: the cycle_counts module is on so the gate is a
    // no-op (the service is mocked in this suite, but keep the fixture
    // truthful to a live org's enablement).
    enabledModules: new Set<ModuleId>(['cycle_counts']),
  };
}

function buildRequest(body: unknown) {
  return new Request('https://test.local/api/v1/cycle-counts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}

describe('POST /api/v1/cycle-counts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 401 without an auth context', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await POST(buildRequest({ scope: 'selection', itemIds: ['11111111-1111-1111-1111-111111111111'] }));
    expect(res.status).toBe(401);
  });

  it('creates a selection count and returns 201 with the result', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const start = vi.fn(async () => ({ id: 'cc-1', lineCount: 2, skipped: 0 }));
    vi.mocked(CycleCountsService).mockImplementationOnce(function () {
      return { start } as unknown as InstanceType<typeof CycleCountsService>;
    });

    const res = await POST(
      buildRequest({
        scope: 'selection',
        itemIds: [
          '11111111-1111-1111-1111-111111111111',
          '22222222-2222-2222-2222-222222222222',
        ],
      }),
    );

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 'cc-1', lineCount: 2, skipped: 0 });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'selection', warehouseId: null }),
    );
  });

  it('returns 400 when a selection has no itemIds', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const res = await POST(buildRequest({ scope: 'selection', itemIds: [] }));
    expect(res.status).toBe(400);
  });

  it('maps a validation ServiceError to 400', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const start = vi.fn(async () => {
      throw new ServiceError('validation_error', 'None active');
    });
    vi.mocked(CycleCountsService).mockImplementationOnce(function () {
      return { start } as unknown as InstanceType<typeof CycleCountsService>;
    });

    const res = await POST(
      buildRequest({ scope: 'selection', itemIds: ['33333333-3333-3333-3333-333333333333'] }),
    );
    expect(res.status).toBe(400);
  });
});

describe('POST /api/v1/cycle-counts: filtered counts (F14)', () => {
  beforeEach(() => vi.clearAllMocks());

  const WH = '0f140000-0000-4000-8000-0000000000a1';
  const KEY = '0f140000-0000-4000-8000-00000000c0de';

  function mockStart(result: unknown = { id: 'cc-9', countNumber: 9, lineCount: 3, skipped: 0, assignedTo: null }) {
    const start = vi.fn(async () => result);
    vi.mocked(CycleCountsService).mockImplementationOnce(function () {
      return { start } as unknown as InstanceType<typeof CycleCountsService>;
    });
    return start;
  }

  it('starts a filtered count and answers 201 with the whole result', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const result = {
      id: 'cc-9',
      countNumber: 9,
      lineCount: 3,
      skipped: 0,
      assignedTo: null,
      books: 1,
      items: 2,
      replay: false,
      criteria: { v: 1, kind: 'filter', warehouseId: WH, warehouseName: 'Warehouse A', types: 'both', below: 10 },
    };
    const start = mockStart(result);
    const res = await POST(
      buildRequest({
        scope: 'filter',
        filter: { warehouseId: WH, types: 'both', below: 10 },
        notes: 'Low-stock check',
        idempotencyKey: KEY,
      }),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual(result);
    expect(start).toHaveBeenCalledWith({
      scope: 'filter',
      filter: { warehouseId: WH, types: 'both', below: 10 },
      notes: 'Low-stock check',
      assignedTo: null,
      idempotencyKey: KEY,
    });
  });

  it('accepts any quantity (below null)', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const start = mockStart();
    const res = await POST(
      buildRequest({ scope: 'filter', filter: { warehouseId: WH, types: 'books', below: null }, idempotencyKey: KEY }),
    );
    expect(res.status).toBe(201);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ filter: { warehouseId: WH, types: 'books', below: null } }));
  });

  it.each([
    ['no retry key', { filter: { warehouseId: WH, types: 'both', below: 10 } }],
    ['a retry key that is not an id', { filter: { warehouseId: WH, types: 'both', below: 10 }, idempotencyKey: 'k' }],
    ['no warehouse', { filter: { types: 'both', below: 10 }, idempotencyKey: KEY }],
    ['an unknown type', { filter: { warehouseId: WH, types: 'assets', below: 10 }, idempotencyKey: KEY }],
    ['a threshold of 0', { filter: { warehouseId: WH, types: 'both', below: 0 }, idempotencyKey: KEY }],
    ['a fractional threshold', { filter: { warehouseId: WH, types: 'both', below: 9.5 }, idempotencyKey: KEY }],
    ['a threshold over 1,000,000', { filter: { warehouseId: WH, types: 'both', below: 1_000_001 }, idempotencyKey: KEY }],
  ])('400 for %s', async (_name, body) => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const start = mockStart();
    const res = await POST(buildRequest({ scope: 'filter', ...body }));
    expect(res.status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it('a still-starting answer is 409 so the phone keeps its key', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const start = vi.fn(async () => {
      throw new ServiceError(
        'conflict',
        'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.',
      );
    });
    vi.mocked(CycleCountsService).mockImplementationOnce(function () {
      return { start } as unknown as InstanceType<typeof CycleCountsService>;
    });
    const res = await POST(
      buildRequest({ scope: 'filter', filter: { warehouseId: WH, types: 'both', below: 10 }, idempotencyKey: KEY }),
    );
    expect(res.status).toBe(409);
  });

  describe('old request bodies are unchanged', () => {
    it('a body with no scope is still a selection', async () => {
      vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
      const start = mockStart({ id: 'cc-1', lineCount: 1, skipped: 0, assignedTo: null });
      const res = await POST(buildRequest({ itemIds: ['11111111-1111-1111-1111-111111111111'] }));
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ id: 'cc-1', lineCount: 1, skipped: 0, assignedTo: null });
      expect(start).toHaveBeenCalledWith({
        scope: 'selection',
        warehouseId: null,
        itemIds: ['11111111-1111-1111-1111-111111111111'],
        groupIds: undefined,
        notes: null,
        assignedTo: null,
      });
    });

    it('a whole-warehouse body is passed on as before', async () => {
      vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
      const start = mockStart();
      await POST(buildRequest({ scope: 'warehouse', warehouseId: WH }));
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ scope: 'warehouse', warehouseId: WH }));
    });

    it('a group body is passed on as before', async () => {
      vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
      const start = mockStart();
      await POST(buildRequest({ scope: 'group', groupIds: ['11111111-1111-1111-1111-111111111111'] }));
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'group', groupIds: ['11111111-1111-1111-1111-111111111111'] }),
      );
    });

    it('an empty selection still says its own sentence', async () => {
      vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
      const res = await POST(buildRequest({ scope: 'selection', itemIds: [] }));
      expect(res.status).toBe(400);
      expect((await res.json()).message).toBe('Pick at least one item to count.');
    });

    it('an empty group still says its own sentence', async () => {
      vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
      const res = await POST(buildRequest({ scope: 'group', groupIds: [] }));
      expect((await res.json()).message).toBe('Pick at least one product group to count.');
    });

    it('filter fields on an old body are ignored, not obeyed', async () => {
      vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
      const start = mockStart();
      await POST(
        buildRequest({
          scope: 'warehouse',
          warehouseId: WH,
          filter: { warehouseId: WH, types: 'books', below: 1 },
          idempotencyKey: KEY,
        }),
      );
      const arg = (start.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
      expect(arg).not.toHaveProperty('filter');
      expect(arg).not.toHaveProperty('idempotencyKey');
    });
  });
});
