import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Rental items are lent and returned through Rentals; they are not ordered.
 * The customer portal never offers one (portalCatalog) and checkout refuses a
 * cart that names one, before the header or any line is written, whole, in
 * the voice of the kit refusal at the same point. A kit's refusal is pinned
 * in portal.pricing-mode.test.ts and is unchanged. Made-up data only.
 */

type Row = Record<string, unknown>;

const { adminRef } = vi.hoisted(() => ({ adminRef: { current: null as unknown } }));

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));

import { portalCatalog, portalSubmitOrder, type PortalContext } from './portal';

const ORG = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const WAREHOUSE = '66666666-6666-4666-8666-666666666666';
const BOOK = '11111111-1111-4111-8111-111111111111';
const RENTAL = '22222222-2222-4222-8222-222222222222';
const KIT = '33333333-3333-4333-8333-333333333333';
const KEY = 'a7e19000-0000-4000-8000-0000000000f1';

const CTX: PortalContext = {
  userId: 'auth-1',
  email: 'buyer@school.example.com',
  customerId: CUSTOMER,
  customerName: 'Harbor Elementary',
  organizationId: ORG,
  orgName: 'Northside Supply',
  orgLogoUrl: null,
  priceListId: null,
  pricingMode: 'no_charge',
};

function item(id: string, over: Row = {}): Row {
  return {
    id,
    organization_id: ORG,
    warehouse_id: WAREHOUSE,
    name: `Item ${id.slice(0, 4)}`,
    sku: `SKU-${id.slice(0, 4)}`,
    quantity_on_hand: 9,
    unit_cost: 2,
    status: 'active',
    awaiting_first_receipt: false,
    deleted_at: null,
    order_catalog_visible: true,
    is_bundle: false,
    is_rental: false,
    ...over,
  };
}

function makeDb(): Record<string, Row[]> {
  return {
    inventory_items: [
      item(BOOK, { name: 'Reading Primer' }),
      item(RENTAL, { name: 'Projector Cart', is_rental: true }),
      item(KIT, { name: 'New Hire Bundle (assembled)', is_bundle: true }),
    ],
    customer_catalog: [BOOK, RENTAL, KIT].map((item_id) => ({ customer_id: CUSTOMER, item_id })),
  };
}

/** An admin client whose reads apply the service's own filters. */
function makeAdmin(db: Record<string, Row[]>) {
  const writes: string[] = [];
  const rpcCalls: string[] = [];
  const selects: string[] = [];
  function chain(table: string) {
    const preds: Array<(r: Row) => boolean> = [];
    let window: [number, number] | null = null;
    const rows = () => {
      const all = (db[table] ?? []).filter((r) => preds.every((p) => p(r)));
      return window ? all.slice(window[0], window[1] + 1) : all;
    };
    const b: Record<string, unknown> = {
      select: (cols?: string) => (selects.push(`${table}:${cols ?? ''}`), b),
      eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), b),
      in: (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b),
      is: (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b),
      order: () => b,
      range: (f: number, t: number) => ((window = [f, t]), b),
      insert: () => (writes.push(`${table}.insert`), b),
      update: () => (writes.push(`${table}.update`), b),
      delete: () => (writes.push(`${table}.delete`), b),
      then: (resolve: (v: { data: Row[]; error: null }) => void) =>
        resolve({ data: rows(), error: null }),
    };
    return b;
  }
  return {
    client: {
      from: (t: string) => chain(t),
      rpc: async (fn: string, args: Row) => {
        rpcCalls.push(fn);
        if (fn === 'portal_order_submission_status') {
          return { data: { outcome: 'none' }, error: null };
        }
        if (fn === 'place_portal_order_request') {
          return { data: { outcome: 'placed', replay: false, order_id: 'o-1', args }, error: null };
        }
        return { data: null, error: { message: `no such function ${fn}` } };
      },
    },
    writes,
    rpcCalls,
    selects,
  };
}

let admin: ReturnType<typeof makeAdmin>;
beforeEach(() => {
  admin = makeAdmin(makeDb());
  adminRef.current = admin.client;
});

const RENTAL_SENTENCE =
  "Projector Cart is a rental item and can't be put on an order. Remove it to continue.";

describe('portal: rental items are not ordered', () => {
  it('the catalog leaves out an allowlisted rental item', async () => {
    const ids = (await portalCatalog(CTX)).map((r) => r.itemId);
    expect(ids).toContain(BOOK);
    expect(ids).not.toContain(RENTAL);
  });

  it('the catalog read asks for the rental flag', async () => {
    await portalCatalog(CTX);
    const reads = admin.selects.filter((c) => c.startsWith('inventory_items:'));
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) expect(r).toContain('is_rental');
  });

  it('checkout refuses a cart with a rental line by name and writes nothing', async () => {
    await expect(
      portalSubmitOrder(CTX, {
        idempotencyKey: KEY,
        lines: [{ itemId: RENTAL, quantity: 1 }],
      }),
    ).rejects.toThrow(RENTAL_SENTENCE);
    expect(admin.writes).toEqual([]);
    expect(admin.rpcCalls).not.toContain('place_portal_order_request');
  });

  it('a mixed cart is refused whole', async () => {
    await expect(
      portalSubmitOrder(CTX, {
        idempotencyKey: KEY,
        lines: [
          { itemId: BOOK, quantity: 1 },
          { itemId: RENTAL, quantity: 2 },
        ],
      }),
    ).rejects.toThrow(RENTAL_SENTENCE);
    expect(admin.writes).toEqual([]);
    expect(admin.rpcCalls).not.toContain('place_portal_order_request');
  });

  it('a cart of ordinary items still goes through', async () => {
    await expect(
      portalSubmitOrder(CTX, { idempotencyKey: KEY, lines: [{ itemId: BOOK, quantity: 1 }] }),
    ).resolves.toBeTruthy();
    expect(admin.rpcCalls).toContain('place_portal_order_request');
  });

  it('a kit line is still refused by the kit sentence', async () => {
    await expect(
      portalSubmitOrder(CTX, { idempotencyKey: KEY, lines: [{ itemId: KIT, quantity: 1 }] }),
    ).rejects.toThrow(
      "New Hire Bundle (assembled) is a pre-assembled kit and can't be put on an order. Order the kit's items instead.",
    );
    expect(admin.rpcCalls).not.toContain('place_portal_order_request');
  });
});
