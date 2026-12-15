import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { withApiContext } from '@/lib/auth/api-context';

import { ROLE_PERMISSIONS } from '@stockpilot/core';

import { itemRow, makeWorld, request as baseRequest, uid, type Who, type World } from './items-paging-test-helpers';
import { GOLDEN } from './route.golden.fixture';

/**
 * The snapshot answer is byte for byte what it was before items could be paged.
 * The same made-up tables are read, the answer is serialized as text, and the
 * text (and the chain of every read the route built) is compared with what the
 * route gave before the paging parameters existed. A request that carries
 * neither itemsLimit nor itemsAfter must keep giving exactly this.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

/** A request as the role's default permissions would make it. */
const request = (world: World, qs = '', who: Who = {}) =>
  baseRequest(world, qs, { permissions: ROLE_PERMISSIONS[who.role ?? 'owner'], ...who });

function goldenWorld(): World {
  return makeWorld({
    warehouses: [
      { id: 'wh1', name: 'Main', organization_id: 'org-1', updated_at: '2026-11-01T09:00:00.000Z' },
      { id: 'wh2', name: 'Annex', organization_id: 'org-1', updated_at: '2026-11-01T09:00:00.000Z' },
    ],
    inventory_items: [
      itemRow(1),
      itemRow(2, { warehouse_id: 'wh2', updated_at: '2026-11-03T09:00:00.000Z' }),
      itemRow(3, { status: 'archived', updated_at: '2026-11-03T10:00:00.000Z' }),
      itemRow(4, { updated_at: '2026-11-04T09:00:00.000Z' }),
      itemRow(5, { is_bundle: true, updated_at: '2026-11-04T09:00:00.000Z' }),
      itemRow(6, { updated_at: '2026-11-05T09:00:00.000Z' }),
    ],
    purchase_orders: [
      {
        id: 'po-1',
        organization_id: 'org-1',
        po_number: 'PO-1',
        status: 'ordered',
        expected_at: null,
        destination_location_id: 'loc-1',
        updated_at: '2026-11-04T09:00:00.000Z',
        destination: { warehouse_id: 'wh1' },
        items: [{ id: 'pol-1', item_id: uid(1), quantity_ordered: 4, quantity_received: 1, unit_cost: 3 }],
      },
    ],
    cycle_counts: [
      {
        id: 'cc-1',
        organization_id: 'org-1',
        count_number: 7,
        status: 'in_progress',
        warehouse_id: 'wh1',
        started_at: '2026-11-04T09:00:00.000Z',
        assigned_to: null,
        notes: null,
        lines: [{ id: 'ccl-1', item_id: uid(1), expected_quantity: 3, counted_quantity: null }],
      },
    ],
    bundles: [
      {
        id: 'b-1',
        organization_id: 'org-1',
        name: 'Starter kit',
        sku: 'KIT-1',
        preassembly_enabled: false,
        phantom_item_id: null,
        is_active: true,
        archived_at: null,
        updated_at: '2026-11-04T09:00:00.000Z',
      },
    ],
    bundle_components: [{ bundle_id: 'b-1', item_id: uid(1), quantity: 2, is_optional: false }],
  });
}

const SINCE = '?since=2026-11-02T00:00:00.000Z';

async function capture(qs: string) {
  const world = goldenWorld();
  const res = await request(world, qs);
  const text = await res.text();
  const chains = world.reads
    .filter((r) => r.sent)
    .map((r) => `${r.call.table}: ${r.call.methods.map((m, i) => `${m}(${JSON.stringify(r.call.args[i])})`).join('.')}`)
    .sort();
  return { status: res.status, text, chains };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-10T12:00:00.000Z'));
  vi.mocked(getWarehouseAccess).mockReset();
  vi.mocked(withApiContext).mockReset();
});
afterEach(() => vi.useRealTimers());

describe('a request without the paging parameters is answered as it always was', () => {
  it.each([
    ['full', ''],
    ['delta', SINCE],
  ] as const)('%s pull: the answer text and the reads are unchanged', async (name, qs) => {
    const got = await capture(qs);
    expect(got.status).toBe(200);
    expect(got.text).toBe(GOLDEN[name].text);
    expect(got.chains).toEqual(GOLDEN[name].chains);
  });
});
