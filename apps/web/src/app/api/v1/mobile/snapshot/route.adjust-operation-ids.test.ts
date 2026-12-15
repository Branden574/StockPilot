import { readFileSync } from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { getWarehouseAccess } from '@/lib/auth/warehouse';

import { GET } from './route';

/**
 * F11-4: the snapshot answer carries one additive boolean, acceptsAdjustOperationIds,
 * true only from a web build that has the keyed adjust route. The phone learns the
 * capability from it (it never guesses) and sends an operation id only after it has
 * seen it. The field is additive: the phone's pull casts the answer to its own type
 * (apps/mobile/src/lib/api.ts) and reads every field by name, so a field it does not
 * know is ignored (pinned below against the source).
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

/** One recorded query: the table, the select string, and every filter call. */
interface Query {
  table: string;
  select: string;
  calls: Array<{ method: string; args: unknown[] }>;
}
type Responder = (q: Query) => { data: unknown; error: unknown };

const queries: Query[] = [];

/**
 * Chainable PostgREST-shaped stub. Every method returns the same object; the
 * chain resolves through `then`, at which point the responder decides what
 * this particular query gets back. Keyed on (table, select string) so the
 * route's THREE distinct inventory_items reads stay tellable apart.
 */
function makeClient(respond: Responder) {
  return {
    from(table: string) {
      const q: Query = { table, select: '', calls: [] };
      queries.push(q);
      const chain: Record<string, unknown> = {};
      const proxy = new Proxy(chain, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => unknown) => {
              const { data, error } = respond(q);
              return Promise.resolve(resolve({ data, error }));
            };
          }
          return (...args: unknown[]) => {
            if (prop === 'select') q.select = String(args[0] ?? '');
            q.calls.push({ method: prop, args });
            return proxy;
          };
        },
      });
      return proxy as never;
    },
  };
}

/** True when this query carries an `.eq(col, value)` filter. */
const hasEq = (q: Query, col: string, value: unknown) =>
  q.calls.some((c) => c.method === 'eq' && c.args[0] === col && c.args[1] === value);

/** The `.range(from, to)` window a paged read asked for. */
const rangeOf = (q: Query) => q.calls.find((c) => c.method === 'range')?.args as
  | [number, number]
  | undefined;

interface World {
  /** Rows the in-scope items query returns (already filtered). */
  items: Array<{ id: string }>;
  /** Every non-bundle item row that changed since the cursor, in scope or not. */
  changedItemIds: string[];
  /** Bundles the (since-filtered) bundles query returns. */
  bundles: Array<{ id: string; name: string }>;
  /** The org's complete active-bundle id set. */
  activeBundleIds: string[];
  /** Force the id-only reads to fail, to prove they fail CLOSED. */
  failIdReads?: boolean;
}

function respondFor(world: World): Responder {
  const err = { message: 'boom', code: 'PGRST999' };
  return (q) => {
    if (q.table === 'warehouses') return { data: [{ id: 'wh1', name: 'Main' }], error: null };
    if (q.table === 'purchase_orders') return { data: [], error: null };
    if (q.table === 'cycle_counts') return { data: [], error: null };
    if (q.table === 'bundle_components') return { data: [], error: null };
    if (q.table === 'bundles') {
      // The id-only read is the removal read; the fat select is the payload.
      if (q.select.trim() === 'id') {
        if (world.failIdReads) return { data: null, error: err };
        const [from, to] = rangeOf(q) ?? [0, 999];
        return {
          data: world.activeBundleIds.slice(from, to + 1).map((id) => ({ id })),
          error: null,
        };
      }
      return { data: world.bundles, error: null };
    }
    if (q.table === 'inventory_items') {
      if (q.select.trim() === 'id') {
        if (world.failIdReads) return { data: null, error: err };
        const [from, to] = rangeOf(q) ?? [0, 999];
        return {
          data: world.changedItemIds.slice(from, to + 1).map((id) => ({ id })),
          error: null,
        };
      }
      // 'id, quantity_on_hand, warehouse_id' is the phantom lookup.
      if (q.select.includes('quantity_on_hand') && !q.select.includes('sku')) {
        return { data: [], error: null };
      }
      const [from, to] = rangeOf(q) ?? [0, 999];
      return {
        data: world.items.slice(from, to + 1).map((i) => ({
          ...i,
          sku: `sku-${i.id}`,
          name: i.id,
          barcode: null,
          quantity_on_hand: 1,
          unit_cost: 0,
          warehouse_id: 'wh1',
          item_type: 'standard',
          is_bundle: false,
          updated_at: '2026-09-05T12:00:00.000Z',
        })),
        error: null,
      };
    }
    return { data: [], error: null };
  };
}

async function callSnapshot(world: Partial<World>, qs = '') {
  const full: World = {
    items: [],
    changedItemIds: [],
    bundles: [],
    activeBundleIds: [],
    ...world,
  };
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'admin',
    permissions: new Set(['bundles:read']),
    enabledModules: new Set(['bundles']),
    supabase: makeClient(respondFor(full)),
  } as never);
  const res = await GET(
    new NextRequest(`http://localhost/api/v1/mobile/snapshot${qs}`),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

const SINCE = '?since=2026-09-05T11:00:00.000Z';

beforeEach(() => {
  queries.length = 0;
  vi.clearAllMocks();
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    readableIds: ['wh1'],
    writableIds: ['wh1'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh1',
  } as never);
});

describe('acceptsAdjustOperationIds', () => {
  it('is true on a full pull', async () => {
    const body = await callSnapshot({});
    expect(body.acceptsAdjustOperationIds).toBe(true);
  });
  it('is true on a delta pull', async () => {
    const body = await callSnapshot({}, SINCE);
    expect(body.acceptsAdjustOperationIds).toBe(true);
  });
  it('is exactly a boolean (never an object, never a version)', async () => {
    const body = await callSnapshot({});
    expect(typeof body.acceptsAdjustOperationIds).toBe('boolean');
  });
});

describe('a phone ignores a snapshot field it does not know', () => {
  const read = (rel: string) =>
    readFileSync(path.resolve(__dirname, '../../../../../../../mobile', rel), 'utf8');
  it('api() returns the parsed answer cast to the caller type, with no schema', () => {
    const api = read('src/lib/api.ts');
    expect(api).toContain('return (await res.json()) as T;');
    expect(api).not.toMatch(/\.parse\(|safeParse|\.strict\(\)/);
  });
  it('the pull reads the snapshot by field name only, from a plain interface', () => {
    const sync = read('src/lib/sync.ts');
    expect(sync).toContain('snap = await api<SnapshotResponse>(path');
    expect(sync).toMatch(/^interface SnapshotResponse \{/m);
    expect(sync).not.toMatch(/SnapshotResponse\)?\.(parse|safeParse)|snapshotSchema|strictObject/);
  });
});
