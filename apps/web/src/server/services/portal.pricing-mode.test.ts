import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The B2B portal catalog under both pricing modes.
 *
 * portalCatalog() is the single source of truth for what a customer may SEE
 * and what they may ORDER — portalSubmitOrder re-validates every submitted
 * line against this exact return set. Widening the catalog therefore widens
 * checkout with it, so the load-bearing property of this suite is that the
 * ALLOWLIST (customer_catalog, in the customer's own org, active, not
 * soft-deleted, not awaiting first receipt) is the only thing that decides
 * membership. The mode decides pricing and nothing else: a missing price used
 * to act as a second, accidental allowlist, and that is what left a no-charge
 * org's portal empty.
 *
 * The admin client below is an in-memory PostgREST stand-in that APPLIES the
 * filters the service asks for rather than replaying a canned rowset — so the
 * fixtures deliberately contain an inactive item, an expected item, a deleted
 * item, another customer's item and another org's item, and every exclusion
 * assertion is proved by the service's own query, not by the mock.
 */

type Row = Record<string, unknown>;

const { adminRef, authUser } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  authUser: { current: null as { id: string } | null },
}));

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
// The cookie-bound client. resolvePortalContext uses it for TWO things: the
// auth.getUser() identity read, and the account-status read that gates the
// portal on user_profiles.disabled_at (see lib/auth/account-status.ts — the
// portal is install point 3 of 3, because it resolves identity itself and then
// reads with the service-role client). An active row is the default here; the
// disabled case is proved in src/lib/auth/account-status.test.ts.
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: authUser.current }, error: null }) },
    from: () => {
      const q: Record<string, unknown> = {};
      const self = () => q;
      q.select = self;
      q.eq = self;
      q.maybeSingle = async () => ({ data: { disabled_at: null }, error: null });
      return q;
    },
  }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));

import { ServiceError } from './context';
import {
  portalCatalog,
  PORTAL_ORDER_UNCONFIRMED_COPY,
  portalSubmitOrder,
  resolvePortalContext,
  type PortalContext,
  type PortalSubmitInput,
} from './portal';

/** Every Place order carries its cart's submission key. */
const SUBMIT_KEY = 'a7e19000-0000-4000-8000-0000000000f1';
function submitWithKey(ctx: PortalContext, input: Omit<PortalSubmitInput, 'idempotencyKey'>) {
  return portalSubmitOrder(ctx, { ...input, idempotencyKey: SUBMIT_KEY });
}

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER_ORG = '00000000-0000-4000-8000-000000000002';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const OTHER_CUSTOMER = '44444444-4444-4444-8444-444444444445';
/** Same org, invited, but nothing allowlisted to them yet. */
const EMPTY_CUSTOMER = '44444444-4444-4444-8444-444444444446';
const PRICE_LIST = '55555555-5555-4555-8555-555555555555';
const WAREHOUSE = '66666666-6666-4666-8666-666666666666';

const ITEM_A = '11111111-1111-4111-8111-111111111111';
const ITEM_B = '22222222-2222-4222-8222-222222222222';
const ITEM_INACTIVE = '33333333-3333-4333-8333-333333333331';
const ITEM_EXPECTED = '33333333-3333-4333-8333-333333333332';
const ITEM_DELETED = '33333333-3333-4333-8333-333333333333';
const ITEM_NOT_ALLOWED = '77777777-7777-4777-8777-777777777777';
const ITEM_OTHER_ORG = '88888888-8888-4888-8888-888888888888';
/** Allowlisted, active and received, but hidden from new ordering (0413). */
const ITEM_HIDDEN = '99999999-9999-4999-8999-999999999999';

/** An inventory row with the columns portalCatalog + portalSubmitOrder read. */
function item(id: string, over: Row = {}): Row {
  return {
    id,
    organization_id: ORG,
    warehouse_id: WAREHOUSE,
    name: `Item ${id.slice(0, 4)}`,
    sku: `SKU-${id.slice(0, 4)}`,
    quantity_on_hand: 28,
    unit_cost: 4.25,
    status: 'active',
    awaiting_first_receipt: false,
    deleted_at: null,
    order_catalog_visible: true,
    ...over,
  };
}

function makeDb(): Record<string, Row[]> {
  return {
    inventory_items: [
      item(ITEM_A),
      item(ITEM_B, { quantity_on_hand: 3 }),
      item(ITEM_INACTIVE, { status: 'inactive' }),
      item(ITEM_EXPECTED, { awaiting_first_receipt: true }),
      item(ITEM_DELETED, { deleted_at: '2026-07-01T00:00:00Z' }),
      item(ITEM_NOT_ALLOWED),
      item(ITEM_OTHER_ORG, { organization_id: OTHER_ORG }),
      item(ITEM_HIDDEN, { order_catalog_visible: false }),
    ],
    // The allowlist deliberately includes the three item-level exclusions and
    // a cross-org row: if any of them surfaces, the catalog gate has widened
    // past the customer's own, orderable items.
    customer_catalog: [
      { customer_id: CUSTOMER, item_id: ITEM_A },
      { customer_id: CUSTOMER, item_id: ITEM_B },
      { customer_id: CUSTOMER, item_id: ITEM_INACTIVE },
      { customer_id: CUSTOMER, item_id: ITEM_EXPECTED },
      { customer_id: CUSTOMER, item_id: ITEM_DELETED },
      { customer_id: CUSTOMER, item_id: ITEM_OTHER_ORG },
      { customer_id: CUSTOMER, item_id: ITEM_HIDDEN },
      { customer_id: OTHER_CUSTOMER, item_id: ITEM_NOT_ALLOWED },
    ],
    // ITEM_B has no entry (quotable); ITEM_NOT_ALLOWED has one, proving a
    // price never grants membership on its own.
    price_list_items: [
      { price_list_id: PRICE_LIST, item_id: ITEM_A, unit_price: 12.5 },
      { price_list_id: PRICE_LIST, item_id: ITEM_NOT_ALLOWED, unit_price: 5 },
    ],
    order_requests: [],
    order_request_lines: [],
  };
}

/**
 * Minimal in-memory admin client: chainable like the real builder, but eq/in/
 * is/range actually filter, so the service's own predicates decide the rowset.
 *
 * `failTables` makes a named table's reads come back the way PostgREST reports
 * a transient failure — `{ data: null, error: { message } }` — which is the
 * exact shape a swallow-the-error reader turns into a silent empty rowset.
 */
function makeAdmin(
  db: Record<string, Row[]>,
  failTables: Record<string, string> = {},
  insertErrors: Record<string, { message: string; code?: string; hint?: string; details?: string }> = {},
  rpcErrors: Record<string, { message: string; code?: string; hint?: string; details?: string }> = {},
) {
  const fromCalls: string[] = [];
  const rpcCalls: Array<{ fn: string; args: Row }> = [];
  const deletes: Array<{ table: string; rows: Row[] }> = [];
  const inserts: Array<{ table: string; rows: Row[] }> = [];
  // Records the size of every `.in()` call, per table — lets a test prove a
  // large id list actually got chunked into multiple bounded calls, rather
  // than one `.in(...)` (which this in-memory client would happily accept
  // even unchunked, since it doesn't emulate PostgREST's max_rows cap).
  const inCallSizes: Record<string, number[]> = {};

  function chain(table: string) {
    const preds: Array<(r: Row) => boolean> = [];
    let written: Row[] | null = null;
    let window: [number, number] | null = null;
    let insertError: { message: string; code?: string; hint?: string; details?: string } | null = null;
    let isDelete = false;

    const rows = (): Row[] => {
      if (written) return written;
      const all = (db[table] ?? []).filter((r) => preds.every((p) => p(r)));
      return window ? all.slice(window[0], window[1] + 1) : all;
    };

    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        // Re-pinned by fix/portal-opens-the-first-accepted-customer: a filter on the joined customer ("customer.status") reads that embedded row.
        const [head, tail] = col.split('.');
        preds.push((r) => (tail ? (r[head!] as Row | undefined)?.[tail] === val : r[col] === val));
        return builder;
      },
      in: (col: string, vals: unknown[]) => {
        (inCallSizes[table] ??= []).push(vals.length);
        preds.push((r) => vals.includes(r[col]));
        return builder;
      },
      is: (col: string, val: unknown) => {
        preds.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      range: (from: number, to: number) => {
        window = [from, to];
        return builder;
      },
      insert: (payload: Row | Row[]) => {
        const added = (Array.isArray(payload) ? payload : [payload]).map((r, i) => ({
          id: `${table}-${i + 1}`,
          ...r,
        }));
        inserts.push({ table, rows: added });
        if (insertErrors[table]) {
          insertError = insertErrors[table]!;
          return builder;
        }
        (db[table] ??= []).push(...added);
        written = added;
        return builder;
      },
      update: () => builder,
      delete: () => {
        isDelete = true;
        return builder;
      },
      maybeSingle: async () =>
        failTables[table]
          ? { data: null, error: { message: failTables[table] } }
          : { data: rows()[0] ?? null, error: null },
      single: async () =>
        failTables[table]
          ? { data: null, error: { message: failTables[table] } }
          : { data: rows()[0] ?? null, error: null },
      then: (resolve: (v: { data: Row[] | null; error: { message: string } | null }) => void) => {
        if (isDelete) {
          const gone = rows();
          deletes.push({ table, rows: gone });
          db[table] = (db[table] ?? []).filter((r) => !gone.includes(r));
          return resolve({ data: null, error: null });
        }
        return resolve(
          insertError
            ? { data: null, error: insertError }
            : failTables[table]
              ? { data: null, error: { message: failTables[table]! } }
              : { data: rows(), error: null },
        );
      },
    };
    return builder;
  }

  return {
    client: {
      from: (table: string) => {
        fromCalls.push(table);
        return chain(table);
      },
      // The submission key's read answers "nothing under this key yet", and
      // place_portal_order_request writes the header and its lines in ONE
      // transaction (insert_order_request_with_lines inside it, 0413 review
      // fix round). A refusal writes nothing at all; a success records both
      // inserts the way the database would. The key's own rules are proved in
      // portal.submission-key.test.ts and the pgTAP suite.
      rpc: async (fn: string, args: Row) => {
        rpcCalls.push({ fn, args });
        if (fn === 'portal_order_submission_status') {
          return { data: { outcome: 'none' }, error: null };
        }
        if (fn !== 'place_portal_order_request') {
          return { data: null, error: { message: `no such function ${fn}` } };
        }
        if (rpcErrors[fn]) return { data: null, error: rpcErrors[fn]! };
        const header: Row = { id: 'order_requests-1', ...(args.p_header as Row) };
        const lines = (args.p_lines as Row[]).map((l, i) => ({
          id: `order_request_lines-${i + 1}`,
          order_request_id: header.id,
          ...l,
        }));
        inserts.push({ table: 'order_requests', rows: [header] });
        inserts.push({ table: 'order_request_lines', rows: lines });
        (db.order_requests ??= []).push(header);
        (db.order_request_lines ??= []).push(...lines);
        return { data: { outcome: 'placed', replay: false, order_id: header.id }, error: null };
      },
    },
    fromCalls,
    rpcCalls,
    inserts,
    deletes,
    inCallSizes,
  };
}

const BASE_CTX = {
  userId: 'auth-1',
  email: 'buyer@school.example.com',
  customerId: CUSTOMER,
  customerName: 'Harbor Elementary',
  organizationId: ORG,
  orgName: 'ACE North Region',
  orgLogoUrl: null,
};

const ctxNoCharge: PortalContext = {
  ...BASE_CTX,
  priceListId: null,
  pricingMode: 'no_charge',
};
const ctxNoChargeWithPriceList: PortalContext = {
  ...BASE_CTX,
  priceListId: PRICE_LIST,
  pricingMode: 'no_charge',
};
const ctxPriced: PortalContext = {
  ...BASE_CTX,
  priceListId: PRICE_LIST,
  pricingMode: 'priced',
};
const ctxNoChargeEmptyAllowlist: PortalContext = {
  ...ctxNoCharge,
  customerId: EMPTY_CUSTOMER,
};

let admin: ReturnType<typeof makeAdmin>;

beforeEach(() => {
  vi.clearAllMocks();
  admin = makeAdmin(makeDb());
  adminRef.current = admin.client;
  authUser.current = { id: 'auth-1' };
});

describe('portalCatalog — pricing modes', () => {
  it('no_charge: returns every allowlisted item even with NO price list', async () => {
    const rows = await portalCatalog(ctxNoCharge);
    expect(rows.map((r) => r.itemId).sort()).toEqual([ITEM_A, ITEM_B]);
    expect(rows.every((r) => r.unitPrice === null)).toBe(true);
    expect(rows.every((r) => r.quotable === false)).toBe(true);
  });

  it('no_charge: ignores the price list entirely when one happens to exist', async () => {
    const rows = await portalCatalog(ctxNoChargeWithPriceList);
    expect(rows.map((r) => r.itemId).sort()).toEqual([ITEM_A, ITEM_B]);
    expect(rows.every((r) => r.unitPrice === null)).toBe(true);
    // Not merely priced-then-nulled: the price list is never even read.
    expect(admin.fromCalls).not.toContain('price_list_items');
  });

  it('priced: shows unpriced allowlisted items as quotable rather than hiding them', async () => {
    const rows = await portalCatalog(ctxPriced);
    const a = rows.find((r) => r.itemId === ITEM_A);
    const b = rows.find((r) => r.itemId === ITEM_B);
    expect(a?.unitPrice).toBe(12.5);
    expect(a?.quotable).toBe(false);
    expect(b).toBeDefined(); // the old behaviour hid it
    expect(b?.unitPrice).toBeNull();
    expect(b?.quotable).toBe(true);
  });

  it('exposes the real on-hand quantity in both modes', async () => {
    expect((await portalCatalog(ctxNoCharge))[0]?.quantityAvailable).toBe(28);
    expect((await portalCatalog(ctxPriced))[0]?.quantityAvailable).toBe(28);
  });

  it('still never projects cost or bin', async () => {
    const row = (await portalCatalog(ctxPriced))[0]!;
    expect(Object.keys(row).sort()).toEqual(
      ['imageUrl', 'itemId', 'name', 'quantityAvailable', 'quotable', 'sku', 'unitPrice'].sort(),
    );
  });
});

describe('portalCatalog — a failed read fails the catalog, it never fakes one', () => {
  /**
   * The failure this suite exists for: a transient price_list_items error used
   * to be swallowed, leaving `prices` empty. In a PRICED org that is not a
   * degraded read, it is a WRONG one — every allowlisted item turns quotable
   * with a null price, the customer is invited to "Request quote" on goods
   * they are genuinely billed for, and checkout stamps
   * unit_price_at_request = 0 onto real order_request_lines. There is no
   * recovery from that write, so the read must fail loudly instead.
   */
  it('priced: a failing price read throws instead of returning a quotable catalog', async () => {
    admin = makeAdmin(makeDb(), { price_list_items: 'connection reset' });
    adminRef.current = admin.client;

    await expect(portalCatalog(ctxPriced)).rejects.toThrow(/could not be loaded/i);
  });

  it('priced: and checkout therefore cannot record a zero price from that failure', async () => {
    admin = makeAdmin(makeDb(), { price_list_items: 'connection reset' });
    adminRef.current = admin.client;

    await expect(
      submitWithKey(ctxPriced, { lines: [{ itemId: ITEM_A, quantity: 3 }] }),
    ).rejects.toThrow(/could not be loaded/i);
    expect(admin.inserts.find((i) => i.table === 'order_request_lines')).toBeUndefined();
    expect(admin.inserts.find((i) => i.table === 'order_requests')).toBeUndefined();
  });

  it('a failing allowlist read throws rather than rendering an empty catalog', async () => {
    admin = makeAdmin(makeDb(), { customer_catalog: 'connection reset' });
    adminRef.current = admin.client;

    await expect(portalCatalog(ctxNoCharge)).rejects.toThrow(/could not be loaded/i);
  });
});

describe('portalCatalog — the allowlist is still the only gate', () => {
  it('still excludes inactive, deleted and awaiting-first-receipt items in both modes', async () => {
    for (const ctx of [ctxNoCharge, ctxPriced]) {
      const ids = (await portalCatalog(ctx)).map((r) => r.itemId);
      expect(ids).not.toContain(ITEM_INACTIVE);
      expect(ids).not.toContain(ITEM_EXPECTED);
      expect(ids).not.toContain(ITEM_DELETED);
    }
  });

  it('never returns another organisation’s item, even when the allowlist points at it', async () => {
    expect((await portalCatalog(ctxNoCharge)).map((r) => r.itemId)).not.toContain(ITEM_OTHER_ORG);
  });

  it('never returns an item allowlisted to a DIFFERENT customer, priced or not', async () => {
    expect((await portalCatalog(ctxPriced)).map((r) => r.itemId)).not.toContain(ITEM_NOT_ALLOWED);
    expect((await portalCatalog(ctxNoCharge)).map((r) => r.itemId)).not.toContain(ITEM_NOT_ALLOWED);
  });

  it('still returns nothing when the allowlist is empty, in either mode', async () => {
    expect(await portalCatalog(ctxNoChargeEmptyAllowlist)).toEqual([]);
    expect(await portalCatalog({ ...ctxPriced, customerId: EMPTY_CUSTOMER })).toEqual([]);
  });
});

describe('portalCatalog — the final inventory_items read is chunked', () => {
  it('returns the FULL set when the allowlist spans several 100-id batches', async () => {
    // 650 > one batch (100), so covering it proves the id list was actually
    // split and stitched back together, not just handed to one `.in(...)`.
    // 100 per batch keeps each URL under the local gateway's ~8 KB limit
    // (~215 uuids) and production's ~395; the old 500 exceeded both.
    const bulkIds = Array.from({ length: 650 }, (_, n) => `bulk-${String(n).padStart(4, '0')}`);
    const db = makeDb();
    db.inventory_items = bulkIds.map((id) => item(id));
    db.customer_catalog = bulkIds.map((id) => ({ customer_id: CUSTOMER, item_id: id }));
    admin = makeAdmin(db);
    adminRef.current = admin.client;

    const rows = await portalCatalog(ctxNoCharge);

    expect(rows.map((r) => r.itemId).sort()).toEqual([...bulkIds].sort());
    // And prove it via the read pattern itself, not just the result: more
    // than one `.in()` call against inventory_items, each within the 100-id
    // batch size, together covering exactly the 650 requested ids.
    const sizes = admin.inCallSizes.inventory_items ?? [];
    expect(sizes).toEqual([100, 100, 100, 100, 100, 100, 50]);
  });

  it('a failing inventory_items batch fails the catalog with the customer-facing message', async () => {
    const bulkIds = Array.from({ length: 250 }, (_, n) => `bulk-${String(n).padStart(4, '0')}`);
    const db = makeDb();
    db.inventory_items = bulkIds.map((id) => item(id));
    db.customer_catalog = bulkIds.map((id) => ({ customer_id: CUSTOMER, item_id: id }));
    admin = makeAdmin(db, { inventory_items: 'URI too long' });
    adminRef.current = admin.client;

    await expect(portalCatalog(ctxNoCharge)).rejects.toThrow(
      'Catalog could not be loaded. Please try again.',
    );
  });
});

describe('portalSubmitOrder — checkout tracks the catalog exactly', () => {
  it('checkout accepts exactly what the catalog showed, in no_charge mode', async () => {
    const rows = await portalCatalog(ctxNoCharge);
    await expect(
      submitWithKey(ctxNoCharge, { lines: [{ itemId: rows[0]!.itemId, quantity: 1 }] }),
    ).resolves.toBeTruthy();
  });

  it('checkout still rejects an item that is not on the allowlist', async () => {
    await expect(
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_NOT_ALLOWED, quantity: 1 }] }),
    ).rejects.toThrow(/no longer available/);
  });

  it('checkout still rejects an inactive / expected / cross-org allowlisted item', async () => {
    for (const id of [ITEM_INACTIVE, ITEM_EXPECTED, ITEM_DELETED, ITEM_OTHER_ORG]) {
      await expect(
        submitWithKey(ctxPriced, { lines: [{ itemId: id, quantity: 1 }] }),
      ).rejects.toThrow(/no longer available/);
    }
  });

  it('records NO price for a no-charge line, and the cost snapshot as always', async () => {
    await submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 2 }] });
    const lines = admin.inserts.find((i) => i.table === 'order_request_lines')!.rows;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      item_id: ITEM_A,
      quantity_requested: 2,
      // NULL, not 0 — nothing was priced, so nothing was agreed at zero.
      unit_price_at_request: null,
      unit_cost_at_request: 4.25,
    });
  });

  it('records the customer price in priced mode, and NO price for a quotable line', async () => {
    await submitWithKey(ctxPriced, {
      lines: [
        { itemId: ITEM_A, quantity: 1 },
        { itemId: ITEM_B, quantity: 1 },
      ],
    });
    const lines = admin.inserts.find((i) => i.table === 'order_request_lines')!.rows;
    expect(lines.find((l) => l.item_id === ITEM_A)?.unit_price_at_request).toBe(12.5);
    // ITEM_B is quotable: to-be-quoted must be distinguishable from agreed-free.
    expect(lines.find((l) => l.item_id === ITEM_B)?.unit_price_at_request).toBeNull();
  });

  it('merges a cart that names the same item twice into ONE summed line', async () => {
    await submitWithKey(ctxPriced, {
      lines: [
        { itemId: ITEM_A, quantity: 5 },
        { itemId: ITEM_B, quantity: 1 },
        { itemId: ITEM_A, quantity: 5 },
      ],
    });
    const lines = admin.inserts.find((i) => i.table === 'order_request_lines')!.rows;
    expect(lines).toHaveLength(2);
    expect(lines.filter((l) => l.item_id === ITEM_A)).toHaveLength(1);
    expect(lines.find((l) => l.item_id === ITEM_A)).toMatchObject({
      quantity_requested: 10,
      unit_price_at_request: 12.5,
      unit_cost_at_request: 4.25,
    });
    expect(lines.find((l) => l.item_id === ITEM_B)?.quantity_requested).toBe(1);
  });
});

describe('resolvePortalContext — the mode comes from the org', () => {
  function seedOrg(settings: unknown, enabled = true) {
    const db = makeDb();
    db.customer_users = [
      {
        customer_id: CUSTOMER,
        user_id: 'auth-1',
        email: 'buyer@school.example.com',
        accepted_at: '2026-07-01T00:00:00Z',
        invited_at: '2026-06-01T00:00:00Z',
        customer: {
          id: CUSTOMER,
          name: 'Harbor Elementary',
          status: 'active',
          organization_id: ORG,
          price_list_id: null,
        },
      },
    ];
    db.organization_modules = [
      { organization_id: ORG, module_id: 'b2b_portal', enabled, settings },
    ];
    db.organizations = [
      { id: ORG, name: 'ACE North Region', logo_url: null, plan: null, access_tier: 'business' },
    ];
    admin = makeAdmin(db);
    adminRef.current = admin.client;
  }

  it('reads an explicit priced mode out of the b2b_portal module settings', async () => {
    seedOrg({ pricingMode: 'priced' });
    const ctx = await resolvePortalContext();
    expect(ctx?.pricingMode).toBe('priced');
  });

  it('defaults to no_charge when the module carries no setting at all', async () => {
    seedOrg(null);
    const ctx = await resolvePortalContext();
    expect(ctx?.pricingMode).toBe('no_charge');
  });

  // Test gap named in review: both cases above seed enabled:true, so nothing
  // exercised the module gate itself. resolvePortalContext must refuse the
  // WHOLE portal (not just fall back on pricing mode) once b2b_portal is
  // disabled for the org — mirrors the org-side gate.
  it('returns null — no portal at all — when the b2b_portal module row is disabled', async () => {
    seedOrg({ pricingMode: 'priced' }, false);
    const ctx = await resolvePortalContext();
    expect(ctx).toBeNull();
  });
});

/**
 * A kit's pre-assembled stock (inventory_items.is_bundle) can never be picked
 * for an order: assembled kits sit in Staging and picking draws placed stock.
 * The New order page's service refuses it; the portal writes its lines with
 * the service-role client and the database line guard does not refuse kit
 * stock yet, so checkout must (review F10, 2026-09-27). An allowlist can name
 * such an item, so the catalog check does not stop it.
 */
describe('portalSubmitOrder — a kit’s pre-assembled stock is refused', () => {
  const KIT_STOCK = '99999999-9999-4999-8999-999999999999';

  function withKitStock() {
    const db = makeDb();
    db.inventory_items!.push(
      item(KIT_STOCK, { name: 'New Hire Bundle (assembled)', is_bundle: true }),
    );
    db.customer_catalog!.push({ customer_id: CUSTOMER, item_id: KIT_STOCK });
    admin = makeAdmin(db);
    adminRef.current = admin.client;
  }

  it('refuses the order by the kit’s name and writes nothing', async () => {
    withKitStock();
    await expect(
      submitWithKey(ctxNoCharge, {
        lines: [
          { itemId: ITEM_A, quantity: 1 },
          { itemId: KIT_STOCK, quantity: 2 },
        ],
      }),
    ).rejects.toThrow(
      "New Hire Bundle (assembled) is a pre-assembled kit and can't be put on an order. Order the kit's items instead.",
    );
    expect(admin.inserts.find((i) => i.table === 'order_requests')).toBeUndefined();
    expect(admin.inserts.find((i) => i.table === 'order_request_lines')).toBeUndefined();
  });

  it('an order of ordinary items still goes through', async () => {
    withKitStock();
    await expect(
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 1 }] }),
    ).resolves.toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// 0413 ordering visibility: an item hidden from new ordering is not in the
// customer's catalog, and checkout refuses it (the catalog is checkout's set).
// The database gate refuses its line even when a hide lands between that read
// and the insert; the header is removed and the customer sees the same
// sentence, which never says why. Showing it again does not touch any
// allowlist.
// ---------------------------------------------------------------------------
describe('portal and items hidden from new ordering', () => {
  it('the catalog leaves out an allowlisted item hidden from ordering, in both modes', async () => {
    for (const ctx of [ctxNoCharge, ctxPriced]) {
      const ids = (await portalCatalog(ctx)).map((r) => r.itemId);
      expect(ids).toContain(ITEM_A);
      expect(ids).not.toContain(ITEM_HIDDEN);
    }
  });

  it('checkout refuses it before anything is written', async () => {
    await expect(
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_HIDDEN, quantity: 1 }] }),
    ).rejects.toThrow('One of the items is no longer available to order.');
    expect(admin.inserts.find((i) => i.table === 'order_requests')).toBeUndefined();
  });

  it('a gate refusal inside the one write says the same sentence and leaves nothing to clean up', async () => {
    admin = makeAdmin(makeDb(), {}, {}, {
      place_portal_order_request: {
        message: 'This item is no longer available for new orders.',
        code: 'P0001',
        hint: 'order_item_hidden',
        details: ITEM_B,
      },
    });
    adminRef.current = admin.client;
    await expect(
      submitWithKey(ctxNoCharge, {
        lines: [
          { itemId: ITEM_B, quantity: 1 },
          { itemId: ITEM_A, quantity: 2 },
        ],
      }),
    ).rejects.toThrow('One of the items is no longer available to order.');
    // The database rolled the header back with the refused line (and with it
    // the header's "New order request" notification), so the service neither
    // wrote a header of its own nor needs a compensating delete.
    expect(admin.inserts).toEqual([]);
    expect(admin.deletes).toEqual([]);
  });

  it('writes the header and its lines in ONE place_portal_order_request call, after the key is read', async () => {
    await submitWithKey(ctxPriced, {
      lines: [
        { itemId: ITEM_B, quantity: 1 },
        { itemId: ITEM_A, quantity: 2 },
      ],
      notes: 'Dock 2',
    });
    expect(admin.rpcCalls.map((c) => c.fn)).toEqual([
      'portal_order_submission_status',
      'place_portal_order_request',
    ]);
    const call = admin.rpcCalls[1]!;
    expect(call.args.p_key).toBe(SUBMIT_KEY);
    expect(call.args.p_header).toEqual({
      organization_id: ORG,
      warehouse_id: WAREHOUSE,
      status: 'pending_approval',
      source: 'portal',
      customer_id: CUSTOMER,
      requester_user_id: 'auth-1',
      requester_email: 'buyer@school.example.com',
      requester_name: 'Harbor Elementary',
      notes: 'Dock 2',
      fulfillment_type: 'pickup',
    });
    expect(call.args.p_lines).toEqual([
      { item_id: ITEM_A, quantity_requested: 2, unit_cost_at_request: 4.25, unit_price_at_request: 12.5 },
      { item_id: ITEM_B, quantity_requested: 1, unit_cost_at_request: 4.25, unit_price_at_request: null },
    ]);
    expect(call.args.p_track_token).toBeUndefined();
    expect(admin.rpcCalls.map((c) => c.fn)).not.toContain('insert_order_request_with_lines');
    // No client write of an order row or line: only reads went through from().
    expect(admin.fromCalls).not.toContain('order_requests');
    expect(admin.fromCalls).not.toContain('order_request_lines');
  });

  // Integrator D2: one ceiling for a line on every path that adds demand,
  // 10,000 units (placement's per-item cap). The cart is summed per item
  // first, so two entries of one item count together.
  it('a line above 10,000 units, summed per item, is refused in words before anything is written', async () => {
    await expect(
      submitWithKey(ctxNoCharge, {
        lines: [
          { itemId: ITEM_A, quantity: 6_000 },
          { itemId: ITEM_A, quantity: 4_001 },
        ],
      }),
    ).rejects.toThrow('A line can have at most 10,000 units.');
    expect(admin.rpcCalls).toEqual([]);
    expect(admin.inserts).toEqual([]);
  });

  it('exactly 10,000 units of one item go through', async () => {
    await submitWithKey(ctxNoCharge, {
      lines: [
        { itemId: ITEM_A, quantity: 6_000 },
        { itemId: ITEM_A, quantity: 4_000 },
      ],
    });
    const lines = admin.inserts.find((i) => i.table === 'order_request_lines')!.rows;
    expect(lines).toEqual([expect.objectContaining({ item_id: ITEM_A, quantity_requested: 10_000 })]);
  });

  it("the database's own line-ceiling refusal reads the same, not as a fault", async () => {
    admin = makeAdmin(makeDb(), {}, {}, {
      place_portal_order_request: {
        message: 'order_lines_invalid',
        code: '22023',
        hint: 'order_lines_invalid',
        details: 'quantity',
      },
    });
    adminRef.current = admin.client;
    await expect(
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 1 }] }),
    ).rejects.toThrow('A line can have at most 10,000 units.');
  });

  it('any other failure of the one write may have committed: the unconfirmed sentence, never "nothing placed"', async () => {
    admin = makeAdmin(makeDb(), {}, {}, {
      place_portal_order_request: { message: 'connection reset', code: '08006' },
    });
    adminRef.current = admin.client;
    await expect(
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 1 }] }),
    ).rejects.toThrow(PORTAL_ORDER_UNCONFIRMED_COPY);
    expect(admin.inserts).toEqual([]);
  });

  it('inserts the lines in item-id order (the lock order every gated writer uses)', async () => {
    await submitWithKey(ctxNoCharge, {
      lines: [
        { itemId: ITEM_B, quantity: 1 },
        { itemId: ITEM_A, quantity: 2 },
      ],
    });
    const lines = admin.inserts.find((i) => i.table === 'order_request_lines')?.rows ?? [];
    expect(lines.map((l) => l.item_id)).toEqual([ITEM_A, ITEM_B]);
  });
});

// S31: the action answers a ServiceError's words and the fixed sentence for
// anything else. Checkout's sentences were plain Errors, and a cart the schema
// refuses threw a ZodError (its whole issue list as text); both are
// validation ServiceErrors now, with the same words.
describe("portalSubmitOrder: checkout's refusals are ServiceErrors with their words (S31)", () => {
  async function refusal(run: () => Promise<unknown>): Promise<ServiceError> {
    try {
      await run();
    } catch (e) {
      expect(e).toBeInstanceOf(ServiceError);
      return e as ServiceError;
    }
    throw new Error('expected a refusal');
  }

  it('a quantity over the schema limit is a validation error with the schema message', async () => {
    const e = await refusal(() =>
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 100_001 }] }),
    );
    expect(e.code).toBe('validation_error');
    expect(e.message).toMatch(/100000/);
    expect(e.message).not.toMatch(/ZodError|\[|"code"/);
    expect(admin.rpcCalls).toEqual([]);
  });

  it.each([
    [
      'an item off the allowlist',
      () => submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_NOT_ALLOWED, quantity: 1 }] }),
      'One of the items is no longer available to order.',
    ],
    [
      'a line over 10,000 units',
      () => submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 10_001 }] }),
      'A line can have at most 10,000 units.',
    ],
  ])('%s', async (_label, run, words) => {
    const e = await refusal(run);
    expect(e.code).toBe('validation_error');
    expect(e.message).toBe(words);
  });

  it('a write that fails for another reason: the unconfirmed sentence (it may have committed), as a ServiceError', async () => {
    admin = makeAdmin(makeDb(), {}, {}, {
      place_portal_order_request: { message: 'connection reset', code: '08006' },
    });
    adminRef.current = admin.client;
    const e = await refusal(() =>
      submitWithKey(ctxNoCharge, { lines: [{ itemId: ITEM_A, quantity: 1 }] }),
    );
    expect(e.message).toBe(PORTAL_ORDER_UNCONFIRMED_COPY);
    expect(e.details).toEqual({ outcome: 'unknown', retryable: true });
  });

  it('a catalog that could not be read: its sentence, as a ServiceError', async () => {
    admin = makeAdmin(makeDb(), { customer_catalog: 'permission denied for table customer_catalog' });
    adminRef.current = admin.client;
    const e = await refusal(() => portalCatalog(ctxNoCharge));
    expect(e.message).toBe('Catalog could not be loaded. Please try again.');
  });
});
