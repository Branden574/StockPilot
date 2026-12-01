import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('./audit', () => ({
  audit: vi.fn(async () => {}),
  auditMany: vi.fn(async (rows: readonly unknown[]) => ({ written: rows.length, lost: 0 })),
}));

const { mockCreateNotification } = vi.hoisted(() => ({
  mockCreateNotification: vi.fn(async () => 'notif-id'),
}));
vi.mock('./notifications', () => ({ createNotification: mockCreateNotification }));

import { audit, auditMany } from './audit';
import {
  archiveExpiredZeroStockItems,
  countEligibleForAutoArchive,
  notifyAutoArchived,
  parseAutoArchiveSettings,
} from './auto-archive';

beforeEach(() => {
  vi.clearAllMocks();
});

/** Rows the list audit wrote. They go through the batched writer (auditMany);
 *  audit() is never called once per row. */
function auditedRows(): unknown[] {
  expect(vi.mocked(audit)).not.toHaveBeenCalled();
  return vi.mocked(auditMany).mock.calls.flatMap(([rows]) => rows);
}

describe('parseAutoArchiveSettings', () => {
  it('accepts valid settings unchanged', () => {
    expect(parseAutoArchiveSettings({ enabled: true, dwellDays: 14 })).toEqual({
      enabled: true,
      dwellDays: 14,
    });
  });

  it('falls back to OFF defaults for missing/garbage input', () => {
    expect(parseAutoArchiveSettings(undefined)).toEqual({ enabled: false, dwellDays: 7 });
    expect(parseAutoArchiveSettings(null)).toEqual({ enabled: false, dwellDays: 7 });
    expect(parseAutoArchiveSettings({ enabled: 'yes' })).toEqual({ enabled: false, dwellDays: 7 });
  });

  it('rejects out-of-range dwellDays (below the 1-day floor / above the 365-day ceiling) by falling back to OFF', () => {
    expect(parseAutoArchiveSettings({ enabled: true, dwellDays: 0 })).toEqual({
      enabled: false,
      dwellDays: 7,
    });
    expect(parseAutoArchiveSettings({ enabled: true, dwellDays: 9999 })).toEqual({
      enabled: false,
      dwellDays: 7,
    });
  });
});

describe('archiveExpiredZeroStockItems', () => {
  it('archives the eligible candidates and audits each', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [
          { id: 'i1', name: 'Dead Stock A' },
          { id: 'i2', name: 'Dead Stock B' },
        ],
        error: null,
      },
      'stock_reservations.select': { data: [], error: null },
      'inventory_items.update': {
        data: [
          { id: 'i1', name: 'Dead Stock A' },
          { id: 'i2', name: 'Dead Stock B' },
        ],
        error: null,
      },
    });
    const ctx = makeServiceContext(stub.client) as never;

    const res = await archiveExpiredZeroStockItems(ctx, 7);

    expect(res.archived).toBe(2);
    expect(res.ids).toEqual(['i1', 'i2']);
    expect(res.items).toEqual([
      { id: 'i1', name: 'Dead Stock A' },
      { id: 'i2', name: 'Dead Stock B' },
    ]);
    expect(res.truncated).toBe(false);

    // Candidate filter chain: active, never-auto-archived, at/below zero,
    // zero_since set + past cutoff, never a rental, oldest-first.
    const candChain = stub.chains.get('inventory_items.select');
    expect(candChain).toContain('eq'); // organization_id / status / auto_archived / is_rental all via eq
    expect(candChain).toContain('lte'); // quantity_on_hand + zero_since cutoff
    expect(candChain).toContain('not'); // zero_since is not null
    expect(candChain).toContain('order');
    expect(candChain).toContain('limit');
    // Rentals sit at zero while checked out — excluded via is_rental=false
    // (there is no item_type='rental' value; item_type is product/book/
    // asset/consumable), never via .neq('item_type', 'rental').
    expect(candChain).not.toContain('neq');

    const candArgs = stub.chainArgs.get('inventory_items.select') ?? [];
    const eqPairs = candChain
      ?.map((method, i) => [method, candArgs[i]] as const)
      .filter(([m]) => m === 'eq')
      .map(([, a]) => a?.[0]);
    expect(eqPairs).toContain('is_rental'); // rentals excluded via is_rental, NOT item_type
    expect(eqPairs).not.toContain('item_type');

    // Reservation exclusion queried by item_id, open reservations only.
    const resvChain = stub.chains.get('stock_reservations.select');
    expect(resvChain).toContain('in');
    expect(resvChain).toContain('is');

    // Race-guarded UPDATE, never touches an already-restocked/un-archived row.
    const updArgs = stub.chainArgs.get('inventory_items.update');
    const payload = updArgs?.[0]?.[0] as Record<string, unknown> | undefined;
    expect(payload?.status).toBe('archived');
    expect(payload?.auto_archived).toBe(true);
    expect(payload?.updated_by).toBeDefined();
    const updChain = stub.chains.get('inventory_items.update');
    expect(updChain).toContain('eq'); // organization_id + status + auto_archived race guards
    expect(updChain).toContain('lte'); // quantity_on_hand race guard

    expect(auditedRows()).toHaveLength(2);
  });

  it('no-ops (no reservation lookup, no UPDATE, no audit) when nothing is past the dwell window', async () => {
    const stub = makeSupabaseStub({ 'inventory_items.select': { data: [], error: null } });
    const ctx = makeServiceContext(stub.client) as never;

    const res = await archiveExpiredZeroStockItems(ctx, 7);

    expect(res).toEqual({ archived: 0, ids: [], items: [], truncated: false, failed: 0 });
    expect(stub.chainsAll.get('stock_reservations.select')).toBeUndefined();
    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
    expect(auditedRows()).toHaveLength(0);
  });

  it('excludes items with an open reservation (approved-unpicked order / open rental) — no UPDATE for a fully-reserved batch', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [
          { id: 'i1', name: 'Dead Stock A' },
          { id: 'i2', name: 'Dead Stock B' },
        ],
        error: null,
      },
      'stock_reservations.select': {
        data: [{ item_id: 'i1' }, { item_id: 'i2' }],
        error: null,
      },
    });
    const ctx = makeServiceContext(stub.client) as never;

    const res = await archiveExpiredZeroStockItems(ctx, 7, { limit: 2 });

    expect(res.archived).toBe(0);
    expect(res.ids).toEqual([]);
    expect(res.items).toEqual([]);
    // The 2-row select hit the caller-supplied limit, so truncated stays true
    // even though nothing ended up archived (there may be more candidates).
    expect(res.truncated).toBe(true);
    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
    expect(auditedRows()).toHaveLength(0);
  });

  it('archives only the non-reserved subset when some candidates are reserved', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [
          { id: 'i1', name: 'Dead Stock A' },
          { id: 'i2', name: 'Reserved Item' },
        ],
        error: null,
      },
      'stock_reservations.select': { data: [{ item_id: 'i2' }], error: null },
      'inventory_items.update': {
        data: [{ id: 'i1', name: 'Dead Stock A' }],
        error: null,
      },
    });
    const ctx = makeServiceContext(stub.client) as never;

    const res = await archiveExpiredZeroStockItems(ctx, 7);

    expect(res.archived).toBe(1);
    expect(res.ids).toEqual(['i1']);
    expect(auditedRows()).toHaveLength(1);
  });

  it('selects only items that have not been deleted', async () => {
    const stub = makeSupabaseStub({ 'inventory_items.select': { data: [], error: null } });
    const ctx = makeServiceContext(stub.client) as never;

    await archiveExpiredZeroStockItems(ctx, 7);

    expect(isCalls(stub, 'inventory_items.select')).toContainEqual(['deleted_at', null]);
  });
});

/** The `.is(column, value)` calls one recorded chain made. */
function isCalls(stub: ReturnType<typeof makeSupabaseStub>, key: string): unknown[][] {
  const chain = stub.chains.get(key) ?? [];
  const args = stub.chainArgs.get(key) ?? [];
  return chain.flatMap((method, i) => (method === 'is' ? [args[i] as unknown[]] : []));
}

describe('countEligibleForAutoArchive', () => {
  it('counts eligible candidates using the same predicate as archiveExpiredZeroStockItems, excluding reserved items', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [{ id: 'i1' }, { id: 'i2' }, { id: 'i3' }],
        error: null,
      },
      'stock_reservations.select': { data: [{ item_id: 'i2' }], error: null },
    });
    const ctx = makeServiceContext(stub.client) as never;

    const count = await countEligibleForAutoArchive(ctx, 7);

    expect(count).toBe(2); // i1, i3 — i2 excluded (reserved)

    // Same candidate filter chain as the archive path: active,
    // never-auto-archived, at/below zero, zero_since set + past cutoff,
    // never a rental, oldest-first.
    const candChain = stub.chains.get('inventory_items.select');
    expect(candChain).toContain('eq');
    expect(candChain).toContain('lte');
    expect(candChain).toContain('not');
    expect(candChain).toContain('order');
    expect(candChain).toContain('limit');
    expect(candChain).not.toContain('neq'); // rentals excluded via is_rental, not item_type

    // Reservation exclusion mirrors the archive path: open reservations only.
    const resvChain = stub.chains.get('stock_reservations.select');
    expect(resvChain).toContain('in');
    expect(resvChain).toContain('is');

    // Read-only preview: never mutates inventory_items.
    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
  });

  it('returns 0 with no reservation lookup when nothing is past the dwell window', async () => {
    const stub = makeSupabaseStub({ 'inventory_items.select': { data: [], error: null } });
    const ctx = makeServiceContext(stub.client) as never;

    const count = await countEligibleForAutoArchive(ctx, 7);

    expect(count).toBe(0);
    expect(stub.chainsAll.get('stock_reservations.select')).toBeUndefined();
  });

  it('returns 0 when every candidate is reserved', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [{ id: 'i1' }, { id: 'i2' }], error: null },
      'stock_reservations.select': {
        data: [{ item_id: 'i1' }, { item_id: 'i2' }],
        error: null,
      },
    });
    const ctx = makeServiceContext(stub.client) as never;

    const count = await countEligibleForAutoArchive(ctx, 7);

    expect(count).toBe(0);
  });

  it('counts only items that have not been deleted', async () => {
    const stub = makeSupabaseStub({ 'inventory_items.select': { data: [], error: null } });
    const ctx = makeServiceContext(stub.client) as never;

    await countEligibleForAutoArchive(ctx, 7);

    expect(isCalls(stub, 'inventory_items.select')).toContainEqual(['deleted_at', null]);
  });
});

describe('notifyAutoArchived', () => {
  const items = [
    { id: 'item-1', name: 'Widget' },
    { id: 'item-2', name: 'Gadget' },
  ];

  it('gates on push_item_auto_archived per recipient: explicit false skips, missing row notifies, explicit true notifies — one notice per (recipient x item)', async () => {
    const stub = makeSupabaseStub({
      'organization_members.select': {
        data: [{ user_id: 'user-a' }, { user_id: 'user-b' }, { user_id: 'user-c' }],
        error: null,
      },
      'notification_preferences.select': {
        data: [
          { user_id: 'user-a', push_item_auto_archived: false },
          { user_id: 'user-c', push_item_auto_archived: true },
          // user-b has NO row at all — the "missing row = notify" branch.
        ],
        error: null,
      },
    });

    await notifyAutoArchived(stub.client, 'org-test', items);

    const calls = mockCreateNotification.mock.calls.map(
      (c) => (c as unknown as [Record<string, unknown>])[0],
    );
    expect(calls).toHaveLength(4); // A: 0, B: 2, C: 2

    // A explicitly opted out — zero notices.
    expect(calls.filter((c) => c.userId === 'user-a')).toHaveLength(0);

    // B has no prefs row at all — missing row = notify — one per archived item.
    const bCalls = calls.filter((c) => c.userId === 'user-b');
    expect(bCalls).toHaveLength(2);
    expect(bCalls.map((c) => (c.metadata as { item_id: string }).item_id).sort()).toEqual([
      'item-1',
      'item-2',
    ]);

    // C explicitly opted in — one per archived item.
    const cCalls = calls.filter((c) => c.userId === 'user-c');
    expect(cCalls).toHaveLength(2);
    expect(cCalls.map((c) => (c.metadata as { item_id: string }).item_id).sort()).toEqual([
      'item-1',
      'item-2',
    ]);

    // Every notice goes through createNotification with the right type and
    // carries the item's id in both metadata and the link.
    for (const call of calls) {
      expect(call.type).toBe('inventory.item.auto_archived');
      const itemId = (call.metadata as { item_id: string }).item_id;
      expect(['item-1', 'item-2']).toContain(itemId);
      expect(call.link).toBe(`/dashboard/inventory/${itemId}`);
    }
  });

  it('reads accepted owners, admins and managers, never a support Act-as seat (docket S36)', async () => {
    const stub = makeSupabaseStub({
      'organization_members.select': { data: [], error: null },
    });

    await notifyAutoArchived(stub.client, 'org-test', items);

    const chain = stub.chains.get('organization_members.select')!;
    const args = stub.chainArgs.get('organization_members.select')!;
    expect(args[chain.indexOf('eq')]).toEqual(['organization_id', 'org-test']);
    expect(args[chain.indexOf('in')]).toEqual(['role', ['owner', 'admin', 'manager']]);
    expect(args[chain.indexOf('not')]).toEqual(['accepted_at', 'is', null]);
    // An Act-as seat is a real owner membership for 45 minutes: without this
    // the platform admin's own account is told about the organization's items.
    expect(args[chain.indexOf('is')]).toEqual(['impersonation_expires_at', null]);
  });

  it('skips the notify pass with zero createNotification calls when there are no owner/admin/manager recipients', async () => {
    const stub = makeSupabaseStub({
      'organization_members.select': { data: [], error: null },
    });

    await notifyAutoArchived(stub.client, 'org-test', items);

    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});
