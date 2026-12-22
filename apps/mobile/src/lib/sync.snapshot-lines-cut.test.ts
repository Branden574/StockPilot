import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pullSnapshot } from './sync';

// vi.mock / vi.hoisted are hoisted above these imports by vitest's transform,
// so declaring them below keeps the import block lint-clean.

/**
 * C16: a snapshot parent whose lines were cut (linesCut, lineCount) is never
 * trimmed or replaced by the pull. Same harness as sync.snapshot-removals.test.ts:
 * the real SQL on a real SQLite.
 */
const netMock = vi.hoisted(() => ({
  getNetworkStateAsync: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })),
}));
vi.mock('expo-network', () => netMock);

const meta = vi.hoisted(() => ({
  store: new Map<string, string>(),
  db: { current: null as unknown },
  // db.ts's cache-wipe generation (deleteOrgData / wipeForSignOut bump it).
  generation: 0,
  // Called before every runAsync, so a test can act mid-write.
  onRun: null as null | ((sql: string) => void),
  // What db.ts deleteOrgData clears (set per test; see beforeEach).
  wipe: null as null | (() => void),
  // What db.ts markCacheUnconfirmed does at an adopt (see beforeEach).
  markUnconfirmed: null as null | (() => void),
  // The account signed in on the device (session-scope.ts).
  liveUserId: 'u1' as string | null,
}));

vi.mock('./db', () => ({
  getDb: async () => meta.db.current,
  currentCacheGeneration: () => meta.generation,
  // The queue itself is tested in db.transaction-queue.test.ts; here a
  // transaction is just the fake db's own.
  withDbTransaction: (
    db: { withTransactionAsync: (t: () => Promise<void>) => Promise<void> },
    task: () => Promise<void>,
  ) => db.withTransactionAsync(task),
  getMeta: async (k: string) => meta.store.get(k) ?? null,
  setMeta: async (k: string, v: string) => {
    meta.store.set(k, v);
  },
  // db.ts deleteOrgData: bump the generation, then clear the org-scoped cache.
  deleteOrgData: vi.fn(async () => {
    meta.generation += 1;
    meta.wipe?.();
  }),
  // db.ts setCacheOwner: the reset and the adopt record the account once the
  // photo clear has answered, with the clear owed when it failed
  // (cache-owner.ts).
  setCacheOwner: vi.fn(async (userId: string, photosCleared: boolean) => {
    meta.store.set('cache_user_id', userId);
    if (photosCleared) meta.store.delete('cache_photos_pending');
    else meta.store.set('cache_photos_pending', userId);
  }),
  // db.ts markPhotosCleared: a clear owed has now worked.
  markPhotosCleared: vi.fn(async () => {
    meta.store.delete('cache_photos_pending');
  }),
  // db.ts markCacheUnconfirmed: the adopt forgets the cursor and the persisted
  // values and marks every cached row unconfirmed.
  markCacheUnconfirmed: vi.fn(async () => {
    meta.markUnconfirmed?.();
  }),
}));
vi.mock('./queue', () => ({
  listPending: vi.fn(async () => []),
  markSending: vi.fn(),
  markOk: vi.fn(),
  markFailed: vi.fn(),
  markRejected: vi.fn(),
  markHeld: vi.fn(),
}));
vi.mock('./session-scope', () => ({
  liveOutboxScope: vi.fn(async () => ({ orgId: 'org-1', userId: meta.liveUserId })),
}));
const apiMock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => apiMock);
vi.mock('./account-disabled-state', () => ({ getAccountDisabled: () => false }));
vi.mock('./enabled-modules', () => ({
  ENABLED_MODULES_META_KEY: 'enabled_modules',
  refreshEnabledModules: vi.fn(),
  rereadFailedEnabledModules: vi.fn(async () => undefined),
}));
vi.mock('./use-effective-permissions', () => ({
  EFFECTIVE_PERMISSIONS_META_KEY: 'effective_permissions',
  refreshEffectivePermissions: vi.fn(),
  rereadFailedEffectivePermissions: vi.fn(async () => undefined),
}));
vi.mock('./warehouse-scope', () => ({
  WAREHOUSE_SCOPE_META_KEY: 'warehouse_scope',
  refreshWarehouseScope: vi.fn(),
}));
// The photo caches a reset clears: photo-cache-wipe.ts runs for real, over
// expo-image's two caches and the in-memory photo links.
const photos = vi.hoisted(() => ({
  clearMemoryCache: vi.fn(async () => true),
  clearDiskCache: vi.fn(async () => true),
  forgetSignedImageUrls: vi.fn(),
}));
vi.mock('expo-image', () => ({
  Image: { clearMemoryCache: photos.clearMemoryCache, clearDiskCache: photos.clearDiskCache },
}));
vi.mock('./image-cache', () => ({ forgetSignedImageUrls: photos.forgetSignedImageUrls }));

/** Verbatim from db.ts SCHEMA_SQL (the tables the pull writes, and the outbox,
 *  which a full pull reads to keep a count this account has not sent yet). */
const DDL = `
  create table warehouses (id text primary key, name text not null);
  create table items (
    id text primary key, sku text not null, name text not null, barcode text,
    quantity_on_hand real not null default 0, unit_cost real not null default 0,
    warehouse_id text, item_type text, last_synced_at integer not null
  );
  create table purchase_orders (
    id text primary key, po_number text, status text, warehouse_id text,
    expected_at text, last_synced_at integer not null
  );
  create table po_lines (
    id text primary key, po_id text not null, item_id text not null,
    qty_ordered real not null, qty_received real not null default 0,
    unit_cost real not null default 0
  );
  create table cycle_counts (
    id text primary key, organization_id text, status text, warehouse_id text,
    warehouse_name text, started_at text, posted_at text, assigned_to text,
    notes text, last_synced_at integer not null, cached_at integer,
    -- added in place at startup by addColumnIfMissing (db.ts), not in SCHEMA_SQL
    count_number integer,
    lines_total integer
  );
  create table cycle_count_lines (
    id text primary key, count_id text not null, item_id text not null,
    item_name text, item_sku text, item_barcode text,
    expected real not null default 0, counted real, updated_at text,
    local_dirty integer not null default 0
  );
  create table bundles (
    id text primary key, name text not null, sku text,
    preassembly_enabled integer not null default 0, phantom_item_id text,
    phantom_qty real not null default 0, phantom_warehouse_id text,
    last_synced_at integer not null
  );
  create table bundle_components (
    bundle_id text not null, item_id text not null, quantity real not null,
    is_optional integer not null default 0, primary key (bundle_id, item_id)
  );
  create table pending_actions (
    id integer primary key autoincrement, kind text not null,
    idempotency_key text not null unique, payload_json text not null,
    created_at integer not null, attempts integer not null default 0,
    last_attempt_at integer, last_error text, status text not null default 'pending',
    -- added in place at startup by addColumnIfMissing (db.ts)
    organization_id text, user_id text
  );`;

/** expo-sqlite's async surface over node:sqlite — same methods sync.ts calls. */
function fakeDb(sqlite: DatabaseSync) {
  return {
    runAsync: async (sql: string, params: unknown[] = []) => {
      meta.onRun?.(sql);
      return sqlite.prepare(sql).run(...(params as never[]));
    },
    getAllAsync: async (sql: string, params: unknown[] = []) =>
      sqlite.prepare(sql).all(...(params as never[])),
    getFirstAsync: async (sql: string, params: unknown[] = []) =>
      sqlite.prepare(sql).get(...(params as never[])) ?? null,
    // expo-sqlite's own shape: BEGIN, task, COMMIT, ROLLBACK on a throw.
    withTransactionAsync: async (fn: () => Promise<void>) => {
      sqlite.exec('BEGIN');
      try {
        await fn();
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

let sqlite: DatabaseSync;
const ids = (sql: string) => (sqlite.prepare(sql).all() as { id: string }[]).map((r) => r.id);

type Snap = Record<string, unknown>;
const emptySnap = (over: Snap = {}): Snap => ({
  serverTime: '2026-09-05T12:00:00.000Z',
  enabledModules: [],
  warehouses: [],
  items: [],
  openPOs: [],
  openCycleCounts: [],
  bundles: [],
  ...over,
});

const bundle = (id: string, name: string) => ({
  id,
  name,
  sku: null,
  preassemblyEnabled: false,
  phantomItemId: null,
  phantomQty: 0,
  phantomWarehouseId: null,
  components: [{ itemId: 'i-keep', quantity: 1, isOptional: false }],
});

const item = (id: string) => ({
  id,
  sku: `sku-${id}`,
  name: id,
  barcode: null,
  quantityOnHand: 1,
  unitCost: 0,
  warehouseId: 'wh1',
  itemType: 'standard',
});

const count = (id: string) => ({
  id,
  status: 'in_progress',
  warehouseId: 'wh1',
  startedAt: '2026-09-01T00:00:00Z',
  assignedTo: null,
  notes: null,
  lines: [{ id: `${id}-l1`, itemId: 'i-keep', expected: 1, counted: null }],
});

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(DDL);
  meta.db.current = fakeDb(sqlite);
  // The cache is the live account's own (cache-owner.ts), as on any phone it
  // has pulled for before. The tests of a cache with no owner recorded take
  // the record away first (noOwnerRecorded): with none, every pull adopts,
  // and an adopt is a full pull.
  meta.store = new Map([['cache_user_id', 'u1']]);
  meta.generation = 0;
  meta.onRun = null;
  meta.liveUserId = 'u1';
  meta.wipe = () => {
    sqlite.exec(`delete from items; delete from warehouses; delete from purchase_orders;
      delete from po_lines; delete from cycle_counts; delete from cycle_count_lines;
      delete from bundles; delete from bundle_components;`);
    // Not cache_user_id: deleteOrgData keeps whose cache it is (cache-owner.ts).
    for (const k of [
      'last_synced_at',
      'enabled_modules',
      'effective_permissions',
      'warehouse_scope',
    ]) {
      meta.store.delete(k);
    }
  };
  meta.markUnconfirmed = () => {
    for (const k of [
      'last_synced_at',
      'enabled_modules',
      'effective_permissions',
      'warehouse_scope',
    ]) {
      meta.store.delete(k);
    }
    sqlite.exec(`update items set last_synced_at = 0; update purchase_orders set last_synced_at = 0;
      update cycle_counts set last_synced_at = 0; update bundles set last_synced_at = 0;`);
  };
  apiMock.api.mockReset();
  netMock.getNetworkStateAsync.mockResolvedValue({
    isConnected: true,
    isInternetReachable: true,
  });
  photos.clearMemoryCache.mockClear();
  photos.clearDiskCache.mockClear();
  photos.forgetSignedImageUrls.mockClear();
});

/** Runs a DELTA pull (a `last_synced_at` cursor is already stored). */
async function deltaPull(snap: Snap) {
  meta.store.set('last_synced_at', '2026-09-05T11:00:00.000Z');
  apiMock.api.mockResolvedValue(snap);
  await pullSnapshot();
}

const line = (id: string, expected = 1) => ({ id, itemId: 'i1', expected, counted: null });
const lines = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => line(`${prefix}-${i}`));
const countWith = (id: string, ls: unknown[], mark: Record<string, unknown> = {}) => ({
  id,
  status: 'in_progress',
  warehouseId: 'wh1',
  startedAt: '2026-09-01T00:00:00Z',
  assignedTo: null,
  notes: null,
  lines: ls,
  ...mark,
});
const poLine = (id: string, qtyReceived = 0) => ({
  id,
  itemId: 'i1',
  qtyOrdered: 5,
  qtyReceived,
  unitCost: 2,
});
const poWith = (id: string, ls: unknown[], mark: Record<string, unknown> = {}) => ({
  id,
  poNumber: 'PO-1',
  status: 'open',
  expectedAt: null,
  warehouseId: 'wh1',
  lines: ls,
  ...mark,
});
const lineIds = (countId: string) =>
  ids(`select id from cycle_count_lines where count_id = '${countId}' order by id`);
const total = (countId: string) =>
  (sqlite.prepare('select lines_total as t from cycle_counts where id = ?').get(countId) as { t: number | null } | undefined)?.t;

beforeEach(() => {
  // What an earlier pull and a visit to the count screen left on the phone:
  // four lines of a long count, one of them with an unsent count.
  sqlite.exec(`
    insert into cycle_counts (id, status, warehouse_id, started_at, last_synced_at)
      values ('cc-long', 'in_progress', 'wh1', '2026-09-01T00:00:00Z', 100);
    insert into cycle_count_lines (id, count_id, item_id, expected, counted, local_dirty)
      values ('cc-long-0', 'cc-long', 'i1', 1, null, 0),
             ('cc-long-1', 'cc-long', 'i1', 1, null, 0),
             ('cc-long-2', 'cc-long', 'i1', 1, 7, 1),
             ('cc-long-late', 'cc-long', 'i1', 1, null, 0);
    insert into purchase_orders (id, po_number, status, warehouse_id, expected_at, last_synced_at)
      values ('po-long', 'PO-1', 'open', 'wh1', null, 100);
    insert into po_lines (id, po_id, item_id, qty_ordered, qty_received, unit_cost)
      values ('po-long-0', 'po-long', 'i1', 5, 0, 2),
             ('po-long-late', 'po-long', 'i1', 5, 3, 2);
  `);
});

describe('a cycle count whose lines were cut (linesCut, lineCount)', () => {
  it('its lines are upserted and the stored lines the snapshot did not carry are KEPT', async () => {
    await deltaPull(
      emptySnap({
        openCycleCounts: [
          countWith('cc-long', [line('cc-long-0', 4), line('cc-long-1')], { linesCut: true, lineCount: 6200 }),
        ],
      }),
    );
    // The late line (the 1,001st, read online by the count screen) is still here, and the dirty one.
    expect(lineIds('cc-long')).toEqual(['cc-long-0', 'cc-long-1', 'cc-long-2', 'cc-long-late']);
    // What the snapshot carried was written (server wins for a clean line).
    expect(
      (sqlite.prepare("select expected as e from cycle_count_lines where id = 'cc-long-0'").get() as { e: number }).e,
    ).toBe(4);
  });

  it('the exact total is stored with the count', async () => {
    await deltaPull(
      emptySnap({ openCycleCounts: [countWith('cc-long', [line('cc-long-0')], { linesCut: true, lineCount: 6200 })] }),
    );
    expect(total('cc-long')).toBe(6200);
  });

  it('a marked count with no usable lineCount still keeps its lines, and stores no total', async () => {
    for (const mark of [{ linesCut: true }, { linesCut: true, lineCount: 'many' }, { linesCut: true, lineCount: 1 }]) {
      await deltaPull(emptySnap({ openCycleCounts: [countWith('cc-long', [line('cc-long-0'), line('cc-long-1')], mark)] }));
      expect(lineIds('cc-long')).toEqual(['cc-long-0', 'cc-long-1', 'cc-long-2', 'cc-long-late']);
      expect(total('cc-long')).toBeNull();
    }
  });

  it('only `true` marks it: linesCut false or "true" is a whole list, trimmed as before', async () => {
    for (const mark of [{ linesCut: false, lineCount: 6200 }, { linesCut: 'true', lineCount: 6200 }, {}]) {
      sqlite.exec("insert or ignore into cycle_count_lines (id, count_id, item_id, expected) values ('cc-long-late','cc-long','i1',1)");
      await deltaPull(emptySnap({ openCycleCounts: [countWith('cc-long', [line('cc-long-0')], mark)] }));
      expect(lineIds('cc-long')).toEqual(['cc-long-0', 'cc-long-2']);
      expect(total('cc-long')).toBeNull();
    }
  });

  it('when the count is whole again the next pull trims as before and clears the total', async () => {
    await deltaPull(
      emptySnap({ openCycleCounts: [countWith('cc-long', [line('cc-long-0')], { linesCut: true, lineCount: 6200 })] }),
    );
    expect(total('cc-long')).toBe(6200);
    await deltaPull(emptySnap({ openCycleCounts: [countWith('cc-long', [line('cc-long-0'), line('cc-long-1')])] }));
    expect(lineIds('cc-long')).toEqual(['cc-long-0', 'cc-long-1', 'cc-long-2']);
    expect(total('cc-long')).toBeNull();
  });

  it('a whole count beside a cut one is trimmed as before (the mark is per count)', async () => {
    sqlite.exec(`insert into cycle_counts (id, status, warehouse_id, started_at, last_synced_at)
        values ('cc-short', 'in_progress', 'wh1', '2026-09-01T00:00:00Z', 100);
      insert into cycle_count_lines (id, count_id, item_id, expected, counted, local_dirty)
        values ('cc-short-0', 'cc-short', 'i1', 1, null, 0), ('cc-short-gone', 'cc-short', 'i1', 1, null, 0);`);
    await deltaPull(
      emptySnap({
        openCycleCounts: [
          countWith('cc-long', [line('cc-long-0')], { linesCut: true, lineCount: 6200 }),
          countWith('cc-short', [line('cc-short-0')]),
        ],
      }),
    );
    expect(lineIds('cc-short')).toEqual(['cc-short-0']);
    expect(lineIds('cc-long')).toContain('cc-long-late');
  });
});

describe('an order whose lines were cut', () => {
  it('its lines are upserted, never replaced: the stored lines the snapshot did not carry stay, with what was received', async () => {
    await deltaPull(
      emptySnap({
        openPOs: [poWith('po-long', [poLine('po-long-0', 2)], { linesCut: true, lineCount: 3000 })],
      }),
    );
    const rows = sqlite.prepare('select id, qty_received as r from po_lines where po_id = ? order by id').all('po-long');
    expect(rows).toEqual([
      { id: 'po-long-0', r: 2 },
      { id: 'po-long-late', r: 3 },
    ]);
  });

  it('a whole order replaces its lines as before', async () => {
    await deltaPull(emptySnap({ openPOs: [poWith('po-long', [poLine('po-long-0', 2)])] }));
    expect(ids("select id from po_lines where po_id = 'po-long' order by id")).toEqual(['po-long-0']);
  });

  it('a marked order with no lines carried keeps its stored lines', async () => {
    await deltaPull(emptySnap({ openPOs: [poWith('po-long', [], { linesCut: true, lineCount: 3000 })] }));
    expect(ids("select id from po_lines where po_id = 'po-long' order by id")).toEqual(['po-long-0', 'po-long-late']);
  });
});
