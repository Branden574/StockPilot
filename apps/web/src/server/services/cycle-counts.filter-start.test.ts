import { beforeEach, describe, expect, it, vi } from 'vitest';

import { COUNT_START_MANAGER_ONLY_COPY, DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub, type MockCall, type QueryResult } from '@/test/supabase-mock';

// Services call the warehouse helpers directly. Default = full access.
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
  VIEW_ONLY_WRITE_REFUSED: 'view only',
}));

vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

import { assertWarehouseAccess } from '@/lib/auth/warehouse';

import { audit } from './audit';
import { ServiceError } from './context';
import { CycleCountsService } from './cycle-counts';

// Made-up ids only (public repository).
const WH = '0f140000-0000-4000-8000-0000000000a1';
const KEY = '0f140000-0000-4000-8000-00000000c0de';
const DANA = '0f140000-0000-4000-8000-0000000000d1';
const CC = '0f140000-0000-4000-8000-0000000000c1';

const CRITERIA = {
  v: 1,
  kind: 'filter',
  warehouseId: WH,
  warehouseName: 'Warehouse A',
  types: 'both',
  below: 10,
};

function started(over: Record<string, unknown> = {}) {
  return {
    cycleCountId: CC,
    countNumber: 123,
    lineCount: 3,
    books: 1,
    items: 2,
    criteria: CRITERIA,
    created: true,
    replay: false,
    ...over,
  };
}

const FILTER = { warehouseId: WH, types: 'both' as const, below: 10 };

function managerCtx(client: unknown, over: Parameters<typeof makeServiceContext>[1] = {}) {
  return makeServiceContext(client, { role: 'manager', ...over });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertWarehouseAccess).mockResolvedValue(undefined as never);
});

describe('CycleCountsService.start (scope filter)', () => {
  it('starts through start_filtered_cycle_count with the filter, notes and retry key', async () => {
    const stub = makeSupabaseStub({ 'rpc:start_filtered_cycle_count': { data: started(), error: null } });
    const svc = new CycleCountsService(managerCtx(stub.client));

    const result = await svc.start({
      scope: 'filter',
      filter: FILTER,
      notes: 'Low-stock check',
      idempotencyKey: KEY,
    });

    const rpc = stub.rpcCalls.find((c) => c.name === 'start_filtered_cycle_count');
    expect(rpc?.args).toEqual({
      p_org: 'org-test',
      p_warehouse_id: WH,
      p_types: 'both',
      p_below: 10,
      p_notes: 'Low-stock check',
      p_idempotency_key: KEY,
    });
    expect(result).toEqual({
      id: CC,
      countNumber: 123,
      lineCount: 3,
      skipped: 0,
      assignedTo: null,
      criteria: CRITERIA,
      books: 1,
      items: 2,
      replay: false,
    });
    // The old snapshot function is never used for a filter.
    expect(stub.rpcCalls.map((c) => c.name)).not.toContain('start_cycle_count');
    // Header and lines are written by the function only.
    expect(stub.fromCalls).not.toContain('cycle_count_lines');
  });

  it('checks warehouse write access before anything is created', async () => {
    vi.mocked(assertWarehouseAccess).mockRejectedValueOnce(new ServiceError('forbidden', 'No access'));
    const stub = makeSupabaseStub({ 'rpc:start_filtered_cycle_count': { data: started(), error: null } });
    const svc = new CycleCountsService(managerCtx(stub.client));

    await expect(svc.start({ scope: 'filter', filter: FILTER, idempotencyKey: KEY })).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WH, 'write', expect.anything());
    expect(stub.rpcCalls).toEqual([]);
  });

  it('refuses a caller below the start floors before any database call', async () => {
    const stub = makeSupabaseStub({});
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'staff' }));
    await expect(svc.start({ scope: 'filter', filter: FILTER, idempotencyKey: KEY })).rejects.toMatchObject({
      code: 'forbidden',
      message: COUNT_START_MANAGER_ONLY_COPY,
    });
    expect(stub.rpcCalls).toEqual([]);
    expect(assertWarehouseAccess).not.toHaveBeenCalled();
  });

  it('refuses books when the Books module is off, before any database call', async () => {
    const stub = makeSupabaseStub({});
    const mods = new Set<ModuleId>(DEFAULT_MODULE_IDS.filter((m) => m !== 'books'));
    const svc = new CycleCountsService(managerCtx(stub.client, { enabledModules: mods }));
    for (const types of ['books', 'both'] as const) {
      await expect(
        svc.start({ scope: 'filter', filter: { ...FILTER, types }, idempotencyKey: KEY }),
      ).rejects.toMatchObject({
        code: 'validation_error',
        message: 'Books are turned off for your organization, so only items can be counted.',
      });
    }
    expect(stub.rpcCalls).toEqual([]);
  });

  describe('assignee pre-check', () => {
    it('runs the warehouse check, then the member check, then cycle_count_assignee_block with its exact argument names, then the start', async () => {
      const seen: string[] = [];
      vi.mocked(assertWarehouseAccess).mockImplementation(async () => {
        seen.push('assertWarehouseAccess');
      });
      const stub = makeSupabaseStub({
        'organization_members.select': () => {
          seen.push('organization_members');
          return { data: { id: 'm-1' }, error: null };
        },
        'rpc:cycle_count_assignee_block': () => {
          seen.push('cycle_count_assignee_block');
          return { data: null, error: null };
        },
        'rpc:start_filtered_cycle_count': () => {
          seen.push('start_filtered_cycle_count');
          return { data: started(), error: null };
        },
        'cycle_counts.select': () => {
          seen.push('cycle_counts.select');
          return { data: { status: 'in_progress', assigned_to: null, assignment_version: 0 }, error: null };
        },
        'rpc:assign_cycle_count': () => {
          seen.push('assign_cycle_count');
          return { data: [{ id: CC, assigned_to: DANA }], error: null };
        },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));

      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });

      expect(seen.slice(0, 4)).toEqual([
        'assertWarehouseAccess',
        'organization_members',
        'cycle_count_assignee_block',
        'start_filtered_cycle_count',
      ]);
      const block = stub.rpcCalls.find((c) => c.name === 'cycle_count_assignee_block');
      // The live 0524 parameter names. PostgREST resolves by name, so any
      // other spelling answers "function not found" and every start fails.
      expect(block?.args).toEqual({
        p_organization_id: 'org-test',
        p_user_id: DANA,
        p_count_id: null,
        p_warehouse_ids: [WH],
        p_unwarehoused: false,
      });
      expect(result.assignedTo).toBe(DANA);
      expect(result.assignError).toBeUndefined();
    });

    it('refuses an assignee the database would refuse, and creates nothing', async () => {
      const stub = makeSupabaseStub({
        'organization_members.select': { data: { id: 'm-1' }, error: null },
        'rpc:cycle_count_assignee_block': { data: 'view_only', error: null },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));

      await expect(
        svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY }),
      ).rejects.toMatchObject({
        code: 'validation_error',
        message:
          "That member is view-only, so they can't count. Choose someone else, or ask an admin to change their role.",
      });
      expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cycle_count_assignee_block']);
    });

    it('refuses a non-member before the definer read', async () => {
      const stub = makeSupabaseStub({ 'organization_members.select': { data: null, error: null } });
      const svc = new CycleCountsService(managerCtx(stub.client));
      await expect(
        svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY }),
      ).rejects.toMatchObject({ code: 'validation_error' });
      expect(stub.rpcCalls).toEqual([]);
    });

    it('fails closed when the pre-check cannot answer', async () => {
      const stub = makeSupabaseStub({
        'organization_members.select': { data: { id: 'm-1' }, error: null },
        'rpc:cycle_count_assignee_block': { data: null, error: { message: 'boom' } },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));
      await expect(
        svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY }),
      ).rejects.toMatchObject({ code: 'internal_error' });
      expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cycle_count_assignee_block']);
    });
  });

  it('keeps the count and says why when the assignment fails after creation', async () => {
    const stub = makeSupabaseStub({
      'organization_members.select': { data: { id: 'm-1' }, error: null },
      'rpc:cycle_count_assignee_block': { data: null, error: null },
      'rpc:start_filtered_cycle_count': { data: started(), error: null },
      'cycle_counts.select': { data: { status: 'in_progress', assigned_to: null, assignment_version: 0 }, error: null },
      'rpc:assign_cycle_count': {
        data: null,
        error: { message: 'invalid_assignee', hint: 'no_warehouse_access' },
      },
    });
    const svc = new CycleCountsService(managerCtx(stub.client));

    const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });

    expect(result.id).toBe(CC);
    expect(result.assignedTo).toBeNull();
    expect(result.assignError).toBe(
      "That member doesn't work in every warehouse this count includes, so they can't count all of it. Choose someone else, or ask an admin to give them the warehouse.",
    );
  });

  // REVIEW-1031 finding 1: a failed assign call is not proof that nobody holds
  // the count (a lost answer after the database committed, or another manager
  // assigning meanwhile). The start reads who holds it before answering.
  describe('after a failed assignment, who holds the count is read again', () => {
    function stubWith(header: () => QueryResult) {
      let reads = 0;
      return makeSupabaseStub({
        'organization_members.select': { data: { id: 'm-1' }, error: null },
        'rpc:cycle_count_assignee_block': { data: null, error: null },
        'rpc:start_filtered_cycle_count': { data: started(), error: null },
        'cycle_counts.select': () => {
          reads += 1;
          // The first read is assign()'s own; the second is the re-read.
          return reads === 1
            ? { data: { status: 'in_progress', assigned_to: null, assignment_version: 0 }, error: null }
            : header();
        },
        'rpc:assign_cycle_count': { data: null, error: { message: 'connection reset' } },
      });
    }

    it('answers the person who holds it, with no error, when the assignment landed after all', async () => {
      const stub = stubWith(() => ({ data: { assigned_to: DANA }, error: null }));
      const svc = new CycleCountsService(managerCtx(stub.client));
      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });
      expect(result.assignedTo).toBe(DANA);
      expect(result.assignError).toBeUndefined();
      expect(result.assignUnconfirmed).toBeUndefined();
    });

    it('keeps the error only when the read confirms nobody holds it', async () => {
      const stub = stubWith(() => ({ data: { assigned_to: null }, error: null }));
      const svc = new CycleCountsService(managerCtx(stub.client));
      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });
      expect(result.assignedTo).toBeNull();
      expect(result.assignError).toBe('The assignment could not be saved.');
      expect(result.assignUnconfirmed).toBeUndefined();
    });

    it('says it could not confirm when the read fails too', async () => {
      const stub = stubWith(() => ({ data: null, error: { message: 'timeout' } }));
      const svc = new CycleCountsService(managerCtx(stub.client));
      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });
      expect(result.assignedTo).toBeNull();
      expect(result.assignUnconfirmed).toBe(true);
    });
  });

  describe('currentAssignee', () => {
    it('reads who holds a count of this organization', async () => {
      const stub = makeSupabaseStub({ 'cycle_counts.select': { data: { assigned_to: DANA }, error: null } });
      const svc = new CycleCountsService(managerCtx(stub.client));
      await expect(svc.currentAssignee(CC)).resolves.toBe(DANA);
      expect(stub.chainArgs.get('cycle_counts.select')).toEqual(
        expect.arrayContaining([['organization_id', 'org-test'], ['id', CC]]),
      );
    });

    it('answers null for an unassigned count and not_found for a missing one', async () => {
      let stub = makeSupabaseStub({ 'cycle_counts.select': { data: { assigned_to: null }, error: null } });
      await expect(new CycleCountsService(managerCtx(stub.client)).currentAssignee(CC)).resolves.toBeNull();
      stub = makeSupabaseStub({ 'cycle_counts.select': { data: null, error: null } });
      await expect(new CycleCountsService(managerCtx(stub.client)).currentAssignee(CC)).rejects.toMatchObject({
        code: 'not_found',
      });
    });

    it('is for someone who may assign counts', async () => {
      const stub = makeSupabaseStub({ 'cycle_counts.select': { data: { assigned_to: null }, error: null } });
      const svc = new CycleCountsService(managerCtx(stub.client, { role: 'staff' }));
      await expect(svc.currentAssignee(CC)).rejects.toMatchObject({ code: 'forbidden' });
      expect(stub.fromCalls).toEqual([]);
    });
  });

  describe('replay (same retry key)', () => {
    it('returns the same count, writes no audit row, and does not assign again when it is already assigned', async () => {
      const stub = makeSupabaseStub({
        'organization_members.select': { data: { id: 'm-1' }, error: null },
        'rpc:cycle_count_assignee_block': { data: null, error: null },
        'rpc:start_filtered_cycle_count': { data: started({ created: false, replay: true }), error: null },
        'cycle_counts.select': { data: { assigned_to: DANA }, error: null },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));

      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });

      expect(result).toMatchObject({ id: CC, countNumber: 123, replay: true, assignedTo: DANA });
      expect(stub.rpcCalls.map((c) => c.name)).not.toContain('assign_cycle_count');
      expect(audit).not.toHaveBeenCalled();
    });

    it('reports the current assignee, never the one asked for, when someone else holds it', async () => {
      const other = '0f140000-0000-4000-8000-0000000000e2';
      const stub = makeSupabaseStub({
        'organization_members.select': { data: { id: 'm-1' }, error: null },
        'rpc:cycle_count_assignee_block': { data: null, error: null },
        'rpc:start_filtered_cycle_count': { data: started({ created: false, replay: true }), error: null },
        'cycle_counts.select': { data: { assigned_to: other }, error: null },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));
      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });
      expect(result.assignedTo).toBe(other);
      expect(stub.rpcCalls.map((c) => c.name)).not.toContain('assign_cycle_count');
    });

    it('assigns when asked and the count is still unassigned (the first try lost its assignment)', async () => {
      let headerReads = 0;
      const stub = makeSupabaseStub({
        'organization_members.select': { data: { id: 'm-1' }, error: null },
        'rpc:cycle_count_assignee_block': { data: null, error: null },
        'rpc:start_filtered_cycle_count': { data: started({ created: false, replay: true }), error: null },
        'cycle_counts.select': () => {
          headerReads += 1;
          return headerReads === 1
            ? { data: { assigned_to: null }, error: null }
            : { data: { status: 'in_progress', assigned_to: null, assignment_version: 0 }, error: null };
        },
        'rpc:assign_cycle_count': { data: [{ id: CC, assigned_to: DANA }], error: null },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));
      const result = await svc.start({ scope: 'filter', filter: FILTER, assignedTo: DANA, idempotencyKey: KEY });
      expect(result.assignedTo).toBe(DANA);
      expect(stub.rpcCalls.filter((c) => c.name === 'assign_cycle_count')).toHaveLength(1);
      // Only the assignment's own row; no second "started" row for a replay.
      expect(vi.mocked(audit).mock.calls.map((c) => (c[0] as { event: string }).event)).toEqual([
        'cycle_count.assigned',
      ]);
    });

    it('leaves an unassigned replay unassigned when nobody was asked for', async () => {
      const stub = makeSupabaseStub({
        'rpc:start_filtered_cycle_count': { data: started({ created: false, replay: true }), error: null },
        'cycle_counts.select': { data: { assigned_to: null }, error: null },
      });
      const svc = new CycleCountsService(managerCtx(stub.client));
      const result = await svc.start({ scope: 'filter', filter: FILTER, idempotencyKey: KEY });
      expect(result.assignedTo).toBeNull();
      expect(stub.rpcCalls.map((c) => c.name)).toEqual(['start_filtered_cycle_count']);
    });
  });

  it('writes the started audit row with the requested scope and the criteria', async () => {
    const stub = makeSupabaseStub({ 'rpc:start_filtered_cycle_count': { data: started(), error: null } });
    const svc = new CycleCountsService(managerCtx(stub.client));
    await svc.start({ scope: 'filter', filter: FILTER, idempotencyKey: KEY });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({
      event: 'cycle_count.started',
      entityType: 'cycle_count',
      entityId: CC,
      after: {
        scope: 'selection',
        requestedScope: 'filter',
        criteria: CRITERIA,
        warehouseId: WH,
        lineCount: 3,
      },
    });
  });

  describe('errors from the start', () => {
    async function startWith(error: { message: string; code?: string; hint?: string }, extra = {}) {
      const stub = makeSupabaseStub({
        'rpc:start_filtered_cycle_count': { data: null, error },
        'warehouses.select': (call: MockCall) => {
          void call;
          return { data: { name: 'Warehouse A' }, error: null };
        },
        ...extra,
      });
      const svc = new CycleCountsService(managerCtx(stub.client));
      return svc
        .start({ scope: 'filter', filter: { warehouseId: WH, types: 'books', below: 10 }, idempotencyKey: KEY })
        .then(
          () => null,
          (e: unknown) => e as ServiceError,
        );
    }

    it.each([
      ['55P03', 'canceling statement due to lock timeout'],
      ['57014', 'canceling statement due to statement timeout'],
    ])('%s is one retryable sentence (the key is kept by the client)', async (code, message) => {
      const e = await startWith({ code, message });
      expect(e).toBeInstanceOf(ServiceError);
      expect(e?.code).toBe('conflict');
      expect(e?.message).toBe(
        'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.',
      );
    });

    it('nothing matched at start names the warehouse and filters', async () => {
      const e = await startWith({ code: 'P0001', message: 'cycle_count_no_items', hint: 'cycle_count_no_items' });
      expect(e?.code).toBe('validation_error');
      expect(e?.message).toBe(
        'Nothing matched when the count started: Warehouse A · Books only · Under 10 units. Stock may have changed since the preview. Change the filters and try again.',
      );
    });

    it.each([
      [
        { code: 'P0001', message: 'idempotency_conflict', hint: 'idempotency_conflict' },
        'conflict',
        'This start was already used with different filters. Reload the page and start again.',
      ],
      [
        { code: '22023', message: 'filter_threshold_invalid', hint: 'filter_threshold_invalid' },
        'validation_error',
        'Enter a whole number from 1 to 1,000,000.',
      ],
      [
        { code: '22023', message: 'books_module_off', hint: 'books_module_off' },
        'validation_error',
        'Books are turned off for your organization, so only items can be counted.',
      ],
      [
        { code: '22023', message: 'invalid_warehouse', hint: 'invalid_warehouse' },
        'forbidden',
        'You cannot count that warehouse.',
      ],
      [{ code: '42501', message: 'forbidden', hint: 'forbidden' }, 'forbidden', COUNT_START_MANAGER_ONLY_COPY],
      [{ code: '42501', message: 'module_disabled', hint: 'module_disabled' }, 'module_disabled', undefined],
    ])('maps %o', async (error, code, message) => {
      const e = await startWith(error);
      expect(e?.code).toBe(code);
      if (message) expect(e?.message).toBe(message);
    });

    it('anything else stays an internal error', async () => {
      const e = await startWith({ code: 'XX000', message: 'something else' });
      expect(e?.code).toBe('internal_error');
    });
  });
});

describe('CycleCountsService.start: old requests are unchanged', () => {
  it('a warehouse start still uses start_cycle_count with the same arguments and result shape', async () => {
    const stub = makeSupabaseStub({
      'rpc:start_cycle_count': { data: [{ cycle_count_id: 'cc-1', line_count: 5 }], error: null },
    });
    const svc = new CycleCountsService(managerCtx(stub.client));
    const result = await svc.start({ scope: 'warehouse', warehouseId: WH });
    expect(result).toEqual({ id: 'cc-1', lineCount: 5, skipped: 0, assignedTo: null });
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['start_cycle_count']);
  });
});
