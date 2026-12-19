import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { adjustSendGate } from './adjust-outbox';
import { endAccountEpoch } from './account-epoch';
import { pullSnapshot, syncNow } from './sync';

/**
 * THE PAGED SNAPSHOT PULL (snapshot-paging.ts), run through pullSnapshot on a
 * real SQLite (node:sqlite) with the db.ts DDL, a faked expo-sqlite surface and
 * a fake server that answers pages the way the route does
 * (apps/web/src/app/api/v1/mobile/snapshot: `itemsLimit`, `itemsAfter`,
 * `itemsNextCursor` only when more remain, a later page carrying only
 * `serverTime`, `items` and the cursor).
 *
 * Made-up data only. Same harness shape as sync.snapshot-removals.test.ts.
 */

const netMock = vi.hoisted(() => ({
  getNetworkStateAsync: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })),
}));
vi.mock('expo-network', () => netMock);

const meta = vi.hoisted(() => ({
  store: new Map<string, string>(),
  db: { current: null as unknown },
  generation: 0,
  onRun: null as null | ((sql: string) => void),
  wipe: null as null | (() => void),
  markUnconfirmed: null as null | (() => void),
  liveUserId: 'u1' as string | null,
  liveOrgId: 'org-1' as string | null,
  stepUpOwed: false,
  setUpHold: null as null | 'owed',
  pending: [] as unknown[],
  log: [] as string[],
}));

vi.mock('./db', () => ({
  getDb: async () => meta.db.current,
  currentCacheGeneration: () => meta.generation,
  withDbTransaction: (
    db: { withTransactionAsync: (t: () => Promise<void>) => Promise<void> },
    task: () => Promise<void>,
  ) => db.withTransactionAsync(task),
  getMeta: async (k: string) => meta.store.get(k) ?? null,
  setMeta: async (k: string, v: string) => {
    meta.store.set(k, v);
  },
  deleteOrgData: vi.fn(async () => {
    meta.generation += 1;
    meta.wipe?.();
  }),
  setCacheOwner: vi.fn(async (userId: string, photosCleared: boolean) => {
    meta.store.set('cache_user_id', userId);
    if (photosCleared) meta.store.delete('cache_photos_pending');
    else meta.store.set('cache_photos_pending', userId);
  }),
  markPhotosCleared: vi.fn(async () => {
    meta.store.delete('cache_photos_pending');
  }),
  markCacheUnconfirmed: vi.fn(async () => {
    meta.markUnconfirmed?.();
  }),
}));
vi.mock('./queue', () => ({
  listPending: vi.fn(async () => {
    meta.log.push('drain');
    return [];
  }),
  markSending: vi.fn(),
  markOk: vi.fn(),
  markFailed: vi.fn(),
  markRejected: vi.fn(),
  markHeld: vi.fn(),
}));
vi.mock('./session-scope', () => ({
  liveOutboxScope: vi.fn(async () => ({
    orgId: meta.liveOrgId,
    userId: meta.liveUserId,
    stepUpOwed: meta.stepUpOwed,
  })),
}));
const apiMock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => apiMock);
vi.mock('./set-up-hold', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./set-up-hold')>()),
  setUpHoldIn: () => meta.setUpHold,
}));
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
vi.mock('expo-image', () => ({
  Image: { clearMemoryCache: vi.fn(async () => true), clearDiskCache: vi.fn(async () => true) },
}));
vi.mock('./image-cache', () => ({ forgetSignedImageUrls: vi.fn() }));

/** Verbatim from db.ts SCHEMA_SQL (the tables the pull writes, and the outbox). */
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
    notes text, last_synced_at integer not null, cached_at integer, count_number integer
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
    organization_id text, user_id text
  );`;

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
const PROGRESS = 'pull_progress';
const OWED = 'full_pull_owed';
const CURSOR = 'last_synced_at';

/** Ids sort as the server's uuid order does: by their number. */
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const wireItem = (id: string, qty = 1) => ({
  id,
  sku: `sku-${id.slice(-4)}`,
  name: `Item ${id.slice(-4)}`,
  barcode: null,
  quantityOnHand: qty,
  unitCost: 0,
  warehouseId: 'wh1',
  itemType: 'standard',
});
const itemIds = () =>
  (sqlite.prepare('select id from items order by id').all() as { id: string }[]).map((r) => r.id);
const stamps = () =>
  (
    sqlite.prepare('select distinct last_synced_at as s from items order by 1').all() as {
      s: number;
    }[]
  ).map((r) => r.s);
const qtyOf = (id: string) =>
  (sqlite.prepare('select quantity_on_hand as q from items where id = ?').get(id) as { q: number })
    .q;
const record = () => {
  const raw = meta.store.get(PROGRESS);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
};

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

interface FakeServer {
  /** Every item id, in id order, that a full answer holds. */
  ids: string[];
  /** The ids a delta (`since`) answer holds. */
  changed?: string[];
  pageSize: number;
  /** Each request's path, in order. */
  paths: string[];
  /** serverTime of request n (0 = page one). */
  time: (n: number) => string;
  /** Runs before request n answers; may throw. */
  before?: (n: number, path: string) => void | Promise<void>;
  /** Changes an answer before it is sent. */
  shape?: (n: number, answer: Record<string, unknown>) => Record<string, unknown>;
  /** Extra fields on page one. */
  pageOne?: Record<string, unknown>;
}

/** The route's paging, as items-paging.ts and route.ts describe it. */
function serve(s: FakeServer) {
  s.paths = [];
  apiMock.api.mockReset();
  apiMock.api.mockImplementation(async (path: string) => {
    const n = s.paths.length;
    s.paths.push(path);
    await s.before?.(n, path);
    const params = new URL(`https://x${path}`).searchParams;
    const after = params.get('itemsAfter');
    const since = params.get('since');
    const universe = since && s.changed ? s.changed : s.ids;
    const rest = universe.filter((id) => (after ? id > after : true));
    const page = rest.slice(0, s.pageSize);
    const more = rest.length > s.pageSize;
    const cursor = more ? { itemsNextCursor: page[page.length - 1] } : {};
    let answer: Record<string, unknown>;
    if (after) {
      answer = { serverTime: s.time(n), items: page.map((id) => wireItem(id)), ...cursor };
    } else {
      answer = {
        serverTime: s.time(n),
        enabledModules: ['items'],
        permissions: ['items:read'],
        warehouses: [{ id: 'wh1', name: 'Main' }],
        items: page.map((id) => wireItem(id)),
        openPOs: [],
        openCycleCounts: [],
        bundles: [],
        ...cursor,
        ...(s.pageOne ?? {}),
      };
    }
    return s.shape ? s.shape(n, answer) : answer;
  });
}

const T = (n: number) => `2026-12-15T10:0${n}:00.000Z`;
function server(ids: number[], pageSize: number, over: Partial<FakeServer> = {}): FakeServer {
  const s: FakeServer = {
    ids: ids.map(uid),
    pageSize,
    paths: [],
    time: T,
    ...over,
  };
  serve(s);
  return s;
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(DDL);
  meta.db.current = fakeDb(sqlite);
  meta.store = new Map([['cache_user_id', 'u1']]);
  meta.generation = 0;
  meta.onRun = null;
  meta.liveUserId = 'u1';
  meta.liveOrgId = 'org-1';
  meta.stepUpOwed = false;
  meta.setUpHold = null;
  meta.log = [];
  // What db.ts clearOrgScopedTables clears (and deleteOrgData's generation bump).
  meta.wipe = () => {
    sqlite.exec(`delete from items; delete from warehouses; delete from purchase_orders;
      delete from po_lines; delete from cycle_counts; delete from cycle_count_lines;
      delete from bundles; delete from bundle_components;`);
    for (const k of [
      CURSOR,
      'enabled_modules',
      'effective_permissions',
      'warehouse_scope',
      'bundles_refill',
      PROGRESS,
      OWED,
    ]) {
      meta.store.delete(k);
    }
  };
  meta.markUnconfirmed = () => {
    for (const k of [
      CURSOR,
      'enabled_modules',
      'effective_permissions',
      'warehouse_scope',
      'bundles_refill',
      PROGRESS,
      OWED,
    ]) {
      meta.store.delete(k);
    }
    sqlite.exec(`update items set last_synced_at = 0; update purchase_orders set last_synced_at = 0;
      update cycle_counts set last_synced_at = 0; update bundles set last_synced_at = 0;`);
  };
  apiMock.api.mockReset();
  netMock.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
  adjustSendGate.resetForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.useRealTimers();
  // What the phone cached on an earlier pull: two items, the first of which a
  // full pull below returns again, the second of which it does not.
  sqlite.exec(`
    insert into items (id, sku, name, quantity_on_hand, unit_cost, warehouse_id, item_type, last_synced_at)
      values ('${uid(1)}', 'sku-old-1', 'Old one', 9, 0, 'wh1', 'standard', 100),
             ('${uid(900)}', 'sku-gone', 'Gone', 1, 0, 'wh1', 'standard', 100);
  `);
});

describe('the request the phone sends', () => {
  it('a full pull asks for pages of 2000, for the account that asked', async () => {
    const s = server([1, 2], 5);
    await pullSnapshot(true);
    expect(s.paths).toEqual(['/api/v1/mobile/snapshot?itemsLimit=2000']);
    expect(apiMock.api.mock.calls[0]?.[1]).toEqual({ asUserId: 'u1' });
  });

  it('a delta asks from its cursor, and asks for pages too', async () => {
    meta.store.set(CURSOR, '2026-12-15T09:00:00.000Z');
    const s = server([1, 2], 5);
    await pullSnapshot();
    expect(s.paths).toEqual([
      `/api/v1/mobile/snapshot?since=${encodeURIComponent('2026-12-15T09:00:00.000Z')}&itemsLimit=2000`,
    ]);
  });

  it('later pages of a full pull name the cursor, and send no since', async () => {
    const s = server([1, 2, 3, 4, 5], 2);
    await pullSnapshot(true);
    expect(s.paths).toEqual([
      '/api/v1/mobile/snapshot?itemsLimit=2000',
      `/api/v1/mobile/snapshot?itemsLimit=2000&itemsAfter=${uid(2)}`,
      `/api/v1/mobile/snapshot?itemsLimit=2000&itemsAfter=${uid(4)}`,
    ]);
    // Later pages go for the same account and workspace as page one.
    expect(apiMock.api.mock.calls[1]?.[1]).toEqual({ asUserId: 'u1', orgId: 'org-1' });
  });

  it('later pages of a delta send the same since again (without it a page is every item)', async () => {
    const since = '2026-12-15T09:00:00.000Z';
    meta.store.set(CURSOR, since);
    const s = server([1, 2, 3, 4, 5], 2, { changed: [1, 2, 3, 4, 5].map(uid) });
    await pullSnapshot();
    const q = encodeURIComponent(since);
    expect(s.paths).toEqual([
      `/api/v1/mobile/snapshot?since=${q}&itemsLimit=2000`,
      `/api/v1/mobile/snapshot?since=${q}&itemsLimit=2000&itemsAfter=${uid(2)}`,
      `/api/v1/mobile/snapshot?since=${q}&itemsLimit=2000&itemsAfter=${uid(4)}`,
    ]);
  });
});

describe('an answer with no itemsNextCursor is complete: applied exactly as before', () => {
  it('a full pull sweeps, writes the cursor, and leaves no record', async () => {
    server([1, 2, 3], 10);
    const res = await pullSnapshot(true);
    expect(res?.items).toBe(3);
    expect(itemIds()).toEqual([uid(1), uid(2), uid(3)]); // uid(900) swept
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(meta.store.has(PROGRESS)).toBe(false);
    expect(meta.store.has(OWED)).toBe(false);
  });

  it('an older server that ignores the parameter and sends everything behaves the same', async () => {
    // No cursor, however many items: the answer is the whole set.
    server([1, 2, 3, 4, 5, 6, 7], 1000);
    await pullSnapshot(true);
    expect(itemIds()).toHaveLength(7);
    expect(meta.store.get(CURSOR)).toBe(T(0));
  });
});

describe('a pull of several pages', () => {
  it('writes every page, and sweeps, writes the cursor and empties the record only after the last', async () => {
    const seen: { n: number; cursor: string | undefined; gone: boolean; rec: boolean; items: number }[] =
      [];
    server([1, 2, 3, 4, 5, 6, 7], 3, {
      before: (n) => {
        seen.push({
          n,
          cursor: meta.store.get(CURSOR),
          gone: itemIds().includes(uid(900)),
          rec: record() !== null,
          items: itemIds().length,
        });
      },
    });
    meta.store.set(CURSOR, '2026-12-15T08:00:00.000Z');
    const res = await pullSnapshot(true);
    expect(res?.items).toBe(7);
    // Page one arrives, then page two and three: at each request the cache is
    // the old cache plus the fresher rows, the old cursor, and the record.
    expect(seen.map((x) => x.n)).toEqual([0, 1, 2]);
    expect(seen[1]).toMatchObject({ cursor: '2026-12-15T08:00:00.000Z', gone: true, rec: true });
    expect(seen[2]).toMatchObject({ cursor: '2026-12-15T08:00:00.000Z', gone: true, rec: true });
    // After page two: uid(1..6) written, uid(900) still there, and the old row too.
    expect(seen[2]?.items).toBe(7);
    // Then, once: the sweep, the cursor (page one's serverTime), the record gone.
    expect(itemIds()).toEqual([1, 2, 3, 4, 5, 6, 7].map(uid));
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(record()).toBeNull();
    // Every row of the pull carries one stamp.
    expect(stamps()).toHaveLength(1);
  });

  it('an exact multiple of the page size: the last full page carries no cursor, and that is the end', async () => {
    const s = server([1, 2, 3, 4, 5, 6], 3);
    await pullSnapshot(true);
    expect(s.paths).toHaveLength(2);
    expect(itemIds()).toEqual([1, 2, 3, 4, 5, 6].map(uid));
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(record()).toBeNull();
  });

  it('page one keeps everything else it writes today: warehouses, modules, permissions, owner', async () => {
    let atPageTwo: Record<string, string | undefined> = {};
    server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) {
          atPageTwo = {
            modules: meta.store.get('enabled_modules'),
            perms: meta.store.get('effective_permissions'),
            owner: meta.store.get('cache_user_id'),
          };
        }
      },
    });
    await pullSnapshot(true);
    expect(atPageTwo).toEqual({ modules: '["items"]', perms: '["items:read"]', owner: 'u1' });
    expect(
      (sqlite.prepare('select id from warehouses').all() as { id: string }[]).map((r) => r.id),
    ).toEqual(['wh1']);
  });

  it('the record page one writes names the pull', async () => {
    let rec: Record<string, unknown> | null = null;
    server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) rec = record();
      },
    });
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    await pullSnapshot(true);
    expect(rec).toMatchObject({
      v: 1,
      t0: T(0),
      stamp: 1_800_000_000_000,
      afterId: uid(2),
      userId: 'u1',
      orgId: 'org-1',
      generation: 0,
      epoch: expect.any(Number),
      startedAt: 1_800_000_000_000,
      mode: 'full',
      since: null,
      stored: 2,
    });
  });

  it('the unconfirmed-row deletes of an adopted cache wait for the last page too', async () => {
    sqlite.exec(`insert into purchase_orders (id, po_number, status, last_synced_at)
      values ('po-marked', 'PO-1', 'open', 100)`);
    meta.store.delete('cache_user_id'); // no owner recorded: the pull adopts, marks, goes full
    let poAtPageTwo = -1;
    server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) {
          poAtPageTwo = (
            sqlite.prepare('select count(*) as c from purchase_orders').get() as { c: number }
          ).c;
        }
      },
    });
    await pullSnapshot();
    expect(poAtPageTwo).toBe(1);
    expect(
      (sqlite.prepare('select count(*) as c from purchase_orders').get() as { c: number }).c,
    ).toBe(0);
  });

  it('the kit sweep waits for the last page, and runs on what page one said', async () => {
    sqlite.exec(`insert into bundles (id, name, last_synced_at) values ('b-old', 'Old kit', 100)`);
    let kitsAtPageTwo = -1;
    server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) {
          kitsAtPageTwo = (
            sqlite.prepare('select count(*) as c from bundles').get() as { c: number }
          ).c;
        }
      },
    });
    await pullSnapshot(true);
    expect(kitsAtPageTwo).toBe(1);
    expect((sqlite.prepare('select count(*) as c from bundles').get() as { c: number }).c).toBe(0);
  });

  it('page one still reconciles what only page one decides: open counts and removed items on a delta', async () => {
    sqlite.exec(`
      insert into cycle_counts (id, status, warehouse_id, started_at, last_synced_at)
        values ('cc-closed', 'in_progress', 'wh1', '2026-12-01T00:00:00Z', 100);`);
    meta.store.set(CURSOR, '2026-12-15T08:00:00.000Z');
    let atPageTwo: { counts: number; removed: boolean } | null = null;
    server([2, 3, 4, 5], 2, {
      changed: [2, 3, 4, 5].map(uid),
      pageOne: { removedItemIds: [uid(900)], removedCut: true },
      before: (n) => {
        if (n === 1) {
          atPageTwo = {
            counts: (sqlite.prepare('select count(*) as c from cycle_counts').get() as { c: number })
              .c,
            removed: !itemIds().includes(uid(900)),
          };
        }
      },
    });
    await pullSnapshot();
    expect(atPageTwo).toEqual({ counts: 0, removed: true });
  });

  it('a delta that pages: the cursor moves to page one serverTime at the end, nothing is swept', async () => {
    meta.store.set(CURSOR, '2026-12-15T08:00:00.000Z');
    server([2, 3, 4, 5], 2, { changed: [2, 3, 4, 5].map(uid) });
    await pullSnapshot();
    expect(meta.store.get(CURSOR)).toBe(T(0));
    // A delta never sweeps: the rows it did not carry stay.
    expect(itemIds()).toEqual([1, 2, 3, 4, 5, 900].map(uid));
    expect(record()).toBeNull();
  });
});

describe('a page that fails leaves the old cache plus fresher rows, and the next pull resumes', () => {
  it('full: rows kept, old cursor kept, record kept; the next pull asks for the next page only, with the same stamp and t0', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    meta.store.set(CURSOR, '2026-12-15T08:00:00.000Z');
    const s = server([1, 2, 3, 4, 5, 6, 7], 2, {
      before: (n) => {
        if (n === 2) throw new TypeError('Network request failed');
      },
    });
    expect(await pullSnapshot(true)).toBeNull();
    // Pages one and two are in; the old rows stay; the old cursor stays.
    expect(itemIds()).toEqual([1, 2, 3, 4, 900].map(uid));
    expect(meta.store.get(CURSOR)).toBe('2026-12-15T08:00:00.000Z');
    expect(record()).toMatchObject({ afterId: uid(4), stamp: 1_800_000_000_000, t0: T(0), stored: 4 });

    // Later (the clock moved on): the pull continues, it does not start over.
    vi.setSystemTime(1_800_000_100_000);
    s.before = undefined;
    s.time = (n) => T(5 + n);
    s.paths = [];
    await pullSnapshot(); // not forced: a record decides
    // Pages 5-6 and 7 are what is left: no page one, no delta.
    expect(s.paths).toEqual([
      `/api/v1/mobile/snapshot?itemsLimit=2000&itemsAfter=${uid(4)}`,
      `/api/v1/mobile/snapshot?itemsLimit=2000&itemsAfter=${uid(6)}`,
    ]);
    expect(itemIds()).toEqual([1, 2, 3, 4, 5, 6, 7].map(uid));
    expect(meta.store.get(CURSOR)).toBe(T(0)); // page one's serverTime, not a later page's
    expect(record()).toBeNull();
    expect(stamps()).toEqual([1_800_000_000_000]); // one stamp for the whole pull
  });

  it('delta: the next pull resumes the delta from afterId with the same since and does not start a new one', async () => {
    const since = '2026-12-15T08:00:00.000Z';
    meta.store.set(CURSOR, since);
    const s = server([2, 3, 4, 5, 6], 2, {
      changed: [2, 3, 4, 5, 6].map(uid),
      before: (n) => {
        if (n === 1) throw httpError(500);
      },
    });
    expect(await pullSnapshot()).toBeNull();
    expect(meta.store.get(CURSOR)).toBe(since);
    expect(record()).toMatchObject({ mode: 'delta', since, afterId: uid(3) });
    s.before = undefined;
    s.paths = [];
    await pullSnapshot();
    const q = encodeURIComponent(since);
    expect(s.paths[0]).toBe(`/api/v1/mobile/snapshot?since=${q}&itemsLimit=2000&itemsAfter=${uid(3)}`);
    expect(s.paths.every((p) => p.includes('itemsAfter='))).toBe(true);
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(record()).toBeNull();
  });

  it('a resume takes precedence over a forced full pull of the caller', async () => {
    meta.store.set(CURSOR, '2026-12-15T08:00:00.000Z');
    const s = server([1, 2, 3, 4, 5], 2, {
      before: (n) => {
        if (n === 1) throw httpError(503);
      },
    });
    await pullSnapshot(true);
    s.before = undefined;
    s.paths = [];
    await pullSnapshot(true);
    expect(s.paths[0]).toContain('itemsAfter=');
  });

  it('a 429 on a later page: nothing more is written, the record stays, no cursor', async () => {
    const s = server([1, 2, 3, 4, 5], 2, {
      before: (n) => {
        if (n === 1) throw httpError(429);
      },
    });
    expect(await pullSnapshot(true)).toBeNull();
    expect(meta.store.has(CURSOR)).toBe(false);
    expect(record()).toMatchObject({ afterId: uid(2) });
    expect(itemIds()).toContain(uid(900));
    expect(s.paths).toHaveLength(2);
  });

  it('a 429 on page one writes nothing and leaves no record', async () => {
    server([1, 2, 3], 2, {
      before: () => {
        throw httpError(429);
      },
    });
    expect(await pullSnapshot(true)).toBeNull();
    expect(record()).toBeNull();
    expect(itemIds()).toEqual([uid(1), uid(900)]);
  });

  it('the send gate: a later page that gets no answer closes it; an answer opens it on page one', async () => {
    let gateAtPageTwo: boolean | null = null;
    server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) {
          gateAtPageTwo = adjustSendGate.canSend();
          throw new TypeError('Network request failed');
        }
      },
    });
    await pullSnapshot(true);
    expect(gateAtPageTwo).toBe(true); // page one answered
    expect(adjustSendGate.canSend()).toBe(false); // page two did not
  });
});

describe('the record is only continued when it is this device’s pull', () => {
  const stopAtPageTwo = () => {
    const s = server([1, 2, 3, 4, 5, 6], 2, {
      before: (n) => {
        if (n === 1) throw new TypeError('Network request failed');
      },
    });
    return s;
  };
  const pageOneAgain = (s: FakeServer) => {
    s.before = undefined;
    s.paths = [];
  };

  it('older than 60 minutes: dropped, and the pull is decided as usual (page one again)', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    const s = stopAtPageTwo();
    await pullSnapshot(true);
    pageOneAgain(s);
    vi.setSystemTime(1_800_000_000_000 + 60 * 60 * 1000);
    await pullSnapshot();
    expect(s.paths[0]).toBe('/api/v1/mobile/snapshot?itemsLimit=2000');
    expect(meta.store.get(CURSOR)).toBe(T(0));
  });

  it('59 minutes old: still continued', async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
    const s = stopAtPageTwo();
    await pullSnapshot(true);
    pageOneAgain(s);
    vi.setSystemTime(1_800_000_000_000 + 59 * 60 * 1000);
    await pullSnapshot();
    expect(s.paths[0]).toContain('itemsAfter=');
  });

  it.each([
    ['another account', () => { meta.liveUserId = 'u2'; meta.store.set('cache_user_id', 'u2'); }],
    ['another workspace', () => { meta.liveOrgId = 'org-2'; }],
    ['another cache generation', () => { meta.generation += 1; }],
    ['another account epoch', () => { endAccountEpoch(); }],
  ])('%s: the record is dropped, and the pull starts at page one', async (_name, change) => {
    const s = stopAtPageTwo();
    await pullSnapshot(true);
    expect(record()).not.toBeNull();
    pageOneAgain(s);
    change();
    await pullSnapshot();
    expect(s.paths[0]).toMatch(/^\/api\/v1\/mobile\/snapshot\?(since=[^&]*&)?itemsLimit=2000$/);
    expect(record()).toBeNull();
  });

  it('a record that is not one we wrote is dropped', async () => {
    meta.store.set(PROGRESS, '{"v":1,"afterId":"x"}');
    const s = server([1, 2], 5);
    await pullSnapshot(true);
    expect(s.paths[0]).toBe('/api/v1/mobile/snapshot?itemsLimit=2000');
  });
});

describe('a wipe, or a change of account, while the pages are coming', () => {
  it('a wipe asked for during a later page stops the loop; the record is gone with the wipe', async () => {
    const s = server([1, 2, 3, 4, 5, 6], 2, {
      before: (n) => {
        if (n === 1) {
          meta.generation += 1; // deleteOrgData: asked for, then queued
          meta.wipe?.();
        }
      },
    });
    expect(await pullSnapshot(true)).toBeNull();
    expect(s.paths).toHaveLength(2); // no third request
    expect(record()).toBeNull();
    expect(meta.store.has(CURSOR)).toBe(false);
    expect(itemIds()).toEqual([]);
  });

  it('a wipe asked for while a page is being written stops it at the next row', async () => {
    server([1, 2, 3, 4, 5, 6], 3);
    let writes = 0;
    meta.onRun = (sql) => {
      // Page two's second row.
      if (/into items/.test(sql) && ++writes === 5) meta.generation += 1;
    };
    expect(await pullSnapshot(true)).toBeNull();
    expect(meta.store.has(CURSOR)).toBe(false);
    meta.wipe?.(); // queued right behind the pull's transaction
    expect(record()).toBeNull();
    expect(itemIds()).toEqual([]);
  });

  it('a wipe asked for during a last page that carries no items writes no cursor', async () => {
    // The route answers a page after a cursor with nothing when the rows that
    // followed were archived meanwhile.
    const s = server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) meta.generation += 1;
      },
      shape: (n, a) => (n === 1 ? { serverTime: T(1), items: [] } : a),
    });
    expect(await pullSnapshot(true)).toBeNull();
    expect(s.paths).toHaveLength(2);
    expect(meta.store.has(CURSOR)).toBe(false);
  });

  it('a wipe asked for while the last page of a delta is written leaves the old cursor', async () => {
    const since = '2026-12-15T08:00:00.000Z';
    meta.store.set(CURSOR, since);
    server([2, 3, 4], 2, { changed: [2, 3, 4].map(uid) });
    let writes = 0;
    meta.onRun = (sql) => {
      // The one row of the last page.
      if (/into items/.test(sql) && ++writes === 3) meta.generation += 1;
    };
    expect(await pullSnapshot()).toBeNull();
    expect(writes).toBe(3);
    expect(meta.store.get(CURSOR)).toBe(since);
  });

  it('the account changes during a later page: nothing more is written, and no cursor', async () => {
    const s = server([1, 2, 3, 4, 5, 6], 2, {
      before: (n) => {
        if (n === 1) {
          endAccountEpoch();
          meta.liveUserId = 'u2';
        }
      },
    });
    expect(await pullSnapshot(true)).toBeNull();
    expect(s.paths).toHaveLength(2);
    expect(meta.store.has(CURSOR)).toBe(false);
    // Page two's rows were not written (the answer belongs to an account that left).
    expect(itemIds()).toEqual([uid(1), uid(2), uid(900)]);
  });

  it('the workspace saved changes between pages: the loop stops, and the record stays for the next tick to judge', async () => {
    const s = server([1, 2, 3, 4, 5, 6], 2);
    // While page one is written, the account's workspace load saves another one.
    meta.onRun = (sql) => {
      if (/into items/.test(sql)) meta.liveOrgId = 'org-9';
    };
    expect(await pullSnapshot(true)).toBeNull();
    expect(s.paths).toHaveLength(1); // page two was never sent
    expect(record()).toMatchObject({ orgId: 'org-1' });
    expect(meta.store.has(CURSOR)).toBe(false);
  });
});

describe('the holds of the top of the pull are checked before every later page', () => {
  const since = '2026-12-15T08:00:00.000Z';
  const pausedAfterPageOne = (hold: () => void) => {
    meta.store.set(CURSOR, since);
    // The hold comes up once page one's rows are written.
    let armed = false;
    meta.onRun = (sql) => {
      if (/into items/.test(sql) && !armed) {
        armed = true;
        hold();
      }
    };
    return server([2, 3, 4, 5, 6], 2, { changed: [2, 3, 4, 5, 6].map(uid) });
  };

  it.each([
    ['the session owes its authenticator code', () => { meta.stepUpOwed = true; }, () => { meta.stepUpOwed = false; }],
    ['the set-up hold is up', () => { meta.setUpHold = 'owed'; }, () => { meta.setUpHold = null; }],
  ])('%s: no second request, no write, the record stays, the cursor is unchanged; when it lifts the pull continues', async (_n, raise, lift) => {
    const s = pausedAfterPageOne(raise);
    expect(await pullSnapshot()).toBeNull();
    expect(s.paths).toHaveLength(1);
    expect(meta.store.get(CURSOR)).toBe(since);
    const rec = record();
    expect(rec).toMatchObject({ afterId: uid(3), stored: 2 });
    expect(itemIds()).toEqual([uid(1), uid(2), uid(3), uid(900)]);
    // The next pull is held at the top; nothing is read.
    expect(await pullSnapshot()).toBeNull();
    expect(s.paths).toHaveLength(1);
    // The hold lifts: the next pull continues from the record.
    lift();
    meta.onRun = null;
    await pullSnapshot();
    expect(s.paths[1]).toContain(`itemsAfter=${uid(3)}`);
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(record()).toBeNull();
  });
});

describe('an answer that is not a later page', () => {
  const dropsTheRecord = async (shape: (n: number, a: Record<string, unknown>) => Record<string, unknown>) => {
    const s = server([1, 2, 3, 4, 5, 6], 2, { shape });
    expect(await pullSnapshot(true)).toBeNull();
    expect(record()).toBeNull();
    expect(meta.store.has(CURSOR)).toBe(false);
    expect(itemIds()).toContain(uid(900)); // no sweep
    // The next tick starts clean.
    s.shape = undefined;
    s.paths = [];
    await pullSnapshot(true);
    expect(s.paths[0]).toBe('/api/v1/mobile/snapshot?itemsLimit=2000');
    expect(meta.store.get(CURSOR)).toBe(T(0));
  };

  it('it carries warehouses (an older server answered the whole snapshot again)', async () => {
    await dropsTheRecord((n, a) => (n === 1 ? { ...a, warehouses: [{ id: 'wh1', name: 'Main' }] } : a));
  });
  it('its first item does not sort after the cursor', async () => {
    await dropsTheRecord((n, a) => (n === 1 ? { ...a, items: [wireItem(uid(2))] } : a));
  });
  it('its items are not a list', async () => {
    await dropsTheRecord((n, a) => (n === 1 ? { ...a, items: 'nope' } : a));
  });
  it('its own cursor does not move on', async () => {
    await dropsTheRecord((n, a) => (n === 1 ? { ...a, itemsNextCursor: uid(2) } : a));
  });
});

describe('page one with a cursor that cannot be read', () => {
  it('nothing of it is applied (it could be a partial answer taken for a whole one)', async () => {
    server([1, 2, 3], 2, { shape: (_n, a) => ({ ...a, itemsNextCursor: 7 }) });
    expect(await pullSnapshot(true)).toBeNull();
    expect(itemIds()).toEqual([uid(1), uid(900)]);
    expect(meta.store.has(CURSOR)).toBe(false);
    expect(record()).toBeNull();
  });
});

describe('removedCut: the next pull is a full one', () => {
  const since = '2026-12-15T08:00:00.000Z';

  it('a delta whose removal list was cut: the rest of the answer is applied, then the next pull is full', async () => {
    meta.store.set(CURSOR, since);
    const s = server([2, 3], 5, {
      changed: [2, 3].map(uid),
      pageOne: { removedCut: true, removedItemIds: [uid(900)] },
    });
    await pullSnapshot();
    expect(itemIds()).toEqual([uid(1), uid(2), uid(3)]); // removal applied, items written
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(meta.store.get(OWED)).toBe('1');
    s.paths = [];
    s.shape = undefined;
    await pullSnapshot(); // not forced
    expect(s.paths[0]).toBe('/api/v1/mobile/snapshot?itemsLimit=2000');
    // A full pull completing clears it.
    expect(meta.store.get(OWED) ?? '').toBe('');
  });

  it('survives an app restart: a new run of the app still asks for the full pull', async () => {
    meta.store.set(CURSOR, since);
    const s = server([2, 3], 5, { changed: [2, 3].map(uid), pageOne: { removedCut: true } });
    await pullSnapshot();
    vi.resetModules();
    const fresh = await import('./sync');
    s.paths = [];
    await fresh.pullSnapshot();
    expect(s.paths[0]).toBe('/api/v1/mobile/snapshot?itemsLimit=2000');
  });

  it('a pull of several pages: the flag is set by page one and the delta still finishes first', async () => {
    meta.store.set(CURSOR, since);
    const s = server([2, 3, 4, 5], 2, {
      changed: [2, 3, 4, 5].map(uid),
      pageOne: { removedCut: true },
    });
    await pullSnapshot();
    expect(s.paths).toHaveLength(2);
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(meta.store.get(OWED)).toBe('1');
  });

  it('a full pull that dies leaves the flag; one that completes clears it', async () => {
    meta.store.set(OWED, '1');
    meta.store.set(CURSOR, since);
    const s = server([1, 2, 3, 4], 2, {
      before: (n) => {
        if (n === 1) throw new TypeError('Network request failed');
      },
    });
    await pullSnapshot();
    expect(s.paths[0]).toBe('/api/v1/mobile/snapshot?itemsLimit=2000'); // owed: full
    expect(meta.store.get(OWED)).toBe('1');
    s.before = undefined;
    await pullSnapshot();
    expect(meta.store.get(OWED) ?? '').toBe('');
  });

  it('an answer without removedCut leaves the flag unset', async () => {
    meta.store.set(CURSOR, since);
    server([2, 3], 5, { changed: [2, 3].map(uid) });
    await pullSnapshot();
    expect(meta.store.has(OWED)).toBe(false);
  });
});

describe('one pull at a time, the drain behind the whole of it', () => {
  it('a tick during a paged pull joins it; the queued writes go after the last page', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const s = server([1, 2, 3, 4, 5], 2, {
      before: async (n) => {
        meta.log.push(`page${n}`);
        if (n === 1) await held;
      },
    });
    const first = syncNow();
    await vi.waitFor(() => expect(s.paths).toHaveLength(2));
    const tick = syncNow(); // the 60 s timer
    release();
    await Promise.all([first, tick]);
    expect(s.paths).toHaveLength(3); // one pull, three pages
    expect(meta.log).toEqual(['page0', 'page1', 'page2', 'drain']);
  });
});

describe('an item that changes while the pages are coming is healed by the delta that follows', () => {
  it('the cursor is page one’s serverTime, so the delta asks for everything changed since the pull began', async () => {
    const s = server([1, 2, 3, 4], 2, { time: (n) => T(n) });
    await pullSnapshot(true);
    expect(meta.store.get(CURSOR)).toBe(T(0));
    expect(qtyOf(uid(1))).toBe(1);
    // After page one went out, the server changed uid(1) (updated_at >= T(0)) and
    // archived uid(2). The delta from T(0) carries the first, and lists the second as removed.
    s.ids = [1, 3, 4].map(uid);
    s.changed = [1].map(uid);
    s.paths = [];
    apiMock.api.mockImplementation(async (path: string) => {
      s.paths.push(path);
      return {
        serverTime: T(9),
        enabledModules: ['items'],
        warehouses: [{ id: 'wh1', name: 'Main' }],
        items: [wireItem(uid(1), 5)],
        openPOs: [],
        openCycleCounts: [],
        bundles: [],
        removedItemIds: [uid(2)],
      };
    });
    await pullSnapshot();
    expect(s.paths[0]).toBe(`/api/v1/mobile/snapshot?since=${encodeURIComponent(T(0))}&itemsLimit=2000`);
    expect(qtyOf(uid(1))).toBe(5);
    expect(itemIds()).toEqual([1, 3, 4].map(uid));
  });
});
