import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ceiling, reportError } = vi.hoisted(() => ({
  // The shared LOOKUP_ROW_CEILING, lowered by the ceiling tests.
  ceiling: { value: 10_000 },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));

import {
  callArgs,
  countedLikePostgrest,
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

import { WarehousesService } from './warehouses';

/**
 * Admin > Warehouses' Items and Users columns (docket B90, part 2).
 *
 * Both were embedded reads counted in JavaScript:
 * `items:inventory_items!warehouse_id (id)` and
 * `assignments:user_warehouse_assignments!warehouse_id (user_id)`. PostgREST
 * cuts every to-many embed at max_rows (1000) with no error, so each cell
 * stopped at 1,000; and Items counted archived and deleted items too, so it
 * disagreed with the warehouse's own page ("Items on hand": active, not
 * deleted) at any size. Items is now an exact HEAD count with the warehouse
 * page's predicate, Users comes from a paged read of the assignments, and
 * only the Admin page asks for them (withCounts); every other caller of
 * list() reads no counts at all.
 */

const ORG = 'org-test';
const W1 = '00000000-0000-4000-8000-0000000000a1';
const W2 = '00000000-0000-4000-8000-0000000000a2';

const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

/** Active, archived and deleted items: W1 holds 1001 active ones. */
function items() {
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 1001; i += 1) {
    out.push({ id: uid(i), organization_id: ORG, warehouse_id: W1, status: 'active', deleted_at: null });
  }
  out.push({ id: uid(5001), organization_id: ORG, warehouse_id: W1, status: 'archived', deleted_at: null });
  out.push({
    id: uid(5002),
    organization_id: ORG,
    warehouse_id: W1,
    status: 'active',
    deleted_at: '2026-01-01T00:00:00Z',
  });
  out.push({ id: uid(5003), organization_id: ORG, warehouse_id: W2, status: 'active', deleted_at: null });
  return out;
}

/** 1200 assignment rows at W1 over 1100 distinct users (100 users twice, by charter). */
function assignments() {
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 1200; i += 1) {
    const user = i < 1100 ? uid(i) : uid(i - 1100);
    out.push({
      id: uid(20_000 + i),
      organization_id: ORG,
      user_id: user,
      warehouse_id: W1,
      charter_id: i < 1100 ? null : uid(9_000),
    });
  }
  out.push({ id: uid(30_000), organization_id: ORG, user_id: uid(1), warehouse_id: W2, charter_id: null });
  return out;
}

/** The warehouse rows, with the embeds the old select asked for (cut at 1000, as PostgREST cuts). */
function warehouses() {
  const embedItems = items()
    .filter((r) => r.warehouse_id === W1)
    .slice(0, 1000)
    .map((r) => ({ id: r.id }));
  const embedAssignments = assignments()
    .filter((r) => r.warehouse_id === W1)
    .slice(0, 1000)
    .map((r) => ({ user_id: r.user_id }));
  const base = {
    organization_id: ORG,
    code: 'C',
    contact_name: null,
    contact_email: null,
    contact_phone: null,
    manager_user_id: null,
    manager: null,
    status: 'active',
    notes: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  return [
    { ...base, id: W1, name: 'Alpha', items: embedItems, assignments: embedAssignments },
    { ...base, id: W2, name: 'Beta', items: [{ id: uid(5003) }], assignments: [{ user_id: uid(1) }] },
  ];
}

function stubFor(overrides: Record<string, unknown> = {}) {
  return makeSupabaseStub({
    'warehouses.select': servedLikePostgrest(warehouses()),
    'warehouse_charters.select': servedLikePostgrest([]),
    'inventory_items.select': countedLikePostgrest(items()),
    'user_warehouse_assignments.select': servedLikePostgrest(assignments()),
    ...(overrides as Record<string, never>),
  });
}

const svcFor = (stub: ReturnType<typeof makeSupabaseStub>) =>
  new WarehousesService(makeServiceContext(stub.client) as never);

beforeEach(() => {
  ceiling.value = 10_000;
  reportError.mockClear();
});

describe('WarehousesService.list withCounts', () => {
  it('counts 1001 active items at a warehouse, not archived or deleted ones', async () => {
    const stub = stubFor();
    const list = await svcFor(stub).list({ withCounts: true });
    const byId = new Map(list.map((w) => [w.id, w]));
    expect(byId.get(W1)?.item_count).toBe(1001);
    expect(byId.get(W2)?.item_count).toBe(1);
  });

  it("counts with the warehouse page's predicate plus the organization, as a HEAD count", async () => {
    const stub = stubFor();
    await svcFor(stub).list({ withCounts: true });
    const chains = stub.chainsAll.get('inventory_items.select') ?? [];
    const argsAll = stub.chainArgsAll.get('inventory_items.select') ?? [];
    expect(chains).toHaveLength(2);
    chains.forEach((methods, p) => {
      const call: MockCall = { table: 'inventory_items', op: 'select', methods, args: argsAll[p]! };
      expect(callArgs(call, 'select')?.[1]).toEqual({ count: 'exact', head: true });
      const eqs = methods.flatMap((m, i) => (m === 'eq' ? [argsAll[p]![i]] : []));
      expect(eqs).toEqual(
        expect.arrayContaining([
          ['organization_id', ORG],
          ['status', 'active'],
        ]),
      );
      expect(eqs.some((e) => e?.[0] === 'warehouse_id')).toBe(true);
      expect(callArgs(call, 'is')).toEqual(['deleted_at', null]);
    });
  });

  it('counts 1100 distinct users over 1200 assignment rows', async () => {
    const stub = stubFor();
    const list = await svcFor(stub).list({ withCounts: true });
    const byId = new Map(list.map((w) => [w.id, w]));
    expect(byId.get(W1)?.user_count).toBe(1100);
    expect(byId.get(W2)?.user_count).toBe(1);
    // Paged, ordered by id, filtered to the organization on every page.
    const chains = stub.chainsAll.get('user_warehouse_assignments.select') ?? [];
    const argsAll = stub.chainArgsAll.get('user_warehouse_assignments.select') ?? [];
    expect(chains).toHaveLength(2);
    chains.forEach((methods, p) => {
      const call: MockCall = {
        table: 'user_warehouse_assignments',
        op: 'select',
        methods,
        args: argsAll[p]!,
      };
      expect(callArgs(call, 'eq')).toEqual(['organization_id', ORG]);
      expect(callArgs(call, 'order')?.[0]).toBe('id');
    });
  });

  it('gives null for a warehouse whose item count fails, and reports it once', async () => {
    const counted = countedLikePostgrest(items());
    const stub = stubFor({
      'inventory_items.select': (call: MockCall) => {
        const eqs = call.methods.flatMap((m, i) => (m === 'eq' ? [call.args[i]] : []));
        if (eqs.some((e) => e?.[0] === 'warehouse_id' && e?.[1] === W2)) {
          return { data: null, error: { message: 'canceling statement due to statement timeout' } };
        }
        return counted(call);
      },
    });
    const list = await svcFor(stub).list({ withCounts: true });
    const byId = new Map(list.map((w) => [w.id, w]));
    expect(byId.get(W1)?.item_count).toBe(1001);
    expect(byId.get(W2)?.item_count).toBeNull();
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('gives null for a count-less answer', async () => {
    const stub = stubFor({ 'inventory_items.select': { data: null, error: null } });
    const list = await svcFor(stub).list({ withCounts: true });
    expect(list.map((w) => w.item_count)).toEqual([null, null]);
  });

  it('gives null Users cells, reported, when the assignments pass the ceiling', async () => {
    ceiling.value = 1100;
    const stub = stubFor();
    const list = await svcFor(stub).list({ withCounts: true });
    expect(list.map((w) => w.user_count)).toEqual([null, null]);
    expect(list.find((w) => w.id === W1)?.item_count).toBe(1001);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('counts exactly at the ceiling', async () => {
    ceiling.value = 1201;
    const stub = stubFor();
    const list = await svcFor(stub).list({ withCounts: true });
    expect(list.find((w) => w.id === W1)?.user_count).toBe(1100);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('WarehousesService.list without withCounts', () => {
  it('asks for no count embeds and reads no items or assignments', async () => {
    const stub = stubFor();
    const list = await svcFor(stub).list();
    const select = String(stub.chainArgs.get('warehouses.select')?.[0]?.[0] ?? '');
    expect(select).not.toMatch(/inventory_items/);
    expect(select).not.toMatch(/user_warehouse_assignments/);
    expect(stub.fromCalls).not.toContain('inventory_items');
    expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
    expect(list.map((w) => [w.item_count, w.user_count])).toEqual([
      [null, null],
      [null, null],
    ]);
  });
});

describe('WarehousesService.list withCounts is bounded', () => {
  it(`counts items for at most ADMIN_COUNT_MAX_WAREHOUSES warehouses; the rest show no number`, async () => {
    const { ADMIN_COUNT_MAX_WAREHOUSES } = await import('./warehouses');
    const n = ADMIN_COUNT_MAX_WAREHOUSES + 5;
    const many = Array.from({ length: n }, (_, i) => ({
      ...warehouses()[1]!,
      id: uid(70_000 + i),
      name: `W ${String(i).padStart(4, '0')}`,
    }));
    const stub = stubFor({ 'warehouses.select': servedLikePostgrest(many) });
    const list = await svcFor(stub).list({ withCounts: true });
    expect(stub.chainsAll.get('inventory_items.select') ?? []).toHaveLength(ADMIN_COUNT_MAX_WAREHOUSES);
    expect(list.slice(0, ADMIN_COUNT_MAX_WAREHOUSES).every((w) => w.item_count === 0)).toBe(true);
    expect(list.slice(ADMIN_COUNT_MAX_WAREHOUSES).every((w) => w.item_count === null)).toBe(true);
    // Reported once, not once per warehouse past the cap.
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('stops every count read at one overall time limit; a stopped count shows no number', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      const stub = stubFor();
      const list = await svcFor(stub).list({ withCounts: true });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(list.map((w) => [w.item_count, w.user_count])).toEqual([
        [null, null],
        [null, null],
      ]);
      for (const key of ['inventory_items.select', 'user_warehouse_assignments.select']) {
        for (const methods of stub.chainsAll.get(key) ?? []) expect(methods).toContain('abortSignal');
      }
    } finally {
      spy.mockRestore();
    }
  });
});
