import { beforeEach, describe, expect, it, vi } from 'vitest';

import { inFilters, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

/**
 * The submit asks the eligibility function about exactly the items the request
 * names (a filter on the function's answer), not about the link's whole
 * catalog. The data API answers at most 1,000 rows to one read, and a function
 * with no ORDER BY gives no promise which 1,000: a request for an item past
 * them was refused as "no longer available" although the page showed it.
 *
 * The stub below answers like the data API: it applies the call's own filters,
 * order and range and never more than 1,000 rows, and its eligible rows come
 * back in a physical order that a stock write can move (the "moved" flag).
 */

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (_key: string, _limit: number, windowMs: number) => ({
    allowed: true,
    count: 1,
    resetAt: Date.now() + windowMs,
  }),
}));
const reportErrorMock = vi.fn(async (_e: unknown, _c: unknown) => undefined);
vi.mock('@/lib/error-reporter', () => ({
  reportError: (e: unknown, c: unknown) => reportErrorMock(e, c),
}));
vi.mock('@/lib/email/order-requests', () => ({
  sendOrderRequestEmail: vi.fn(async () => undefined),
}));
const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => adminHolder.client) }));

import { POST } from './route';

const TOKEN = 'pub_token_abcdef0123456789';
const WAREHOUSE_ID = '11111111-1111-1111-1111-111111111111';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REFUSAL = {
  error: 'invalid_line',
  message:
    'This item is no longer available through this request form. Please remove it and submit again.',
};

function request(lines: Array<{ itemId: string; quantity: number }>) {
  return new Request('https://test.local/api/v1/public/order-requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: TOKEN,
      warehouseId: WAREHOUSE_ID,
      requesterName: 'Sam Example',
      requesterEmail: 'sam@school.example',
      lines,
    }),
  }) as unknown as Parameters<typeof POST>[0];
}

function wire(opts: {
  eligible: Array<{ item_id: string; max_qty: number | null }>;
  rpcError?: boolean;
  link?: Record<string, unknown>;
  orderable?: boolean;
}) {
  const itemRows = opts.eligible.map((e) => ({
    id: e.item_id,
    name: `Item ${e.item_id.slice(-4)}`,
    unit_cost: 2,
    is_bundle: false,
  }));
  const rpcCalls: Array<{ ins: string[][]; windows: unknown[] }> = [];
  const served = servedLikePostgrest(opts.eligible);
  const stub = makeSupabaseStub({
    'public_request_links.select.maybeSingle': {
      data: {
        id: 'link-1',
        organization_id: 'org-1',
        active: true,
        expires_at: null,
        available_from: null,
        available_until: null,
        default_max_qty: null,
        ...(opts.link ?? {}),
      },
      error: null,
    },
    'organization_modules.select.maybeSingle': { data: { module_id: 'public_requests' }, error: null },
    'warehouses.select.maybeSingle': {
      data: { id: WAREHOUSE_ID, is_public_orderable: opts.orderable ?? true, organization_id: 'org-1' },
      error: null,
    },
    'rpc:public_link_eligible_items': (call) => {
      if (call.methods.length > 1) {
        rpcCalls.push({
          ins: inFilters(call).map(([, v]) => v as string[]),
          windows: call.args.filter((_, i) => call.methods[i] === 'range'),
        });
      }
      if (opts.rpcError) return { data: null, error: { message: 'boom' } };
      return served(call);
    },
    'inventory_items.select': servedLikePostgrest(itemRows),
    'rpc:insert_order_request_with_lines': {
      data: { id: 'req-1', organization_id: 'org-1', warehouse_id: WAREHOUSE_ID },
      error: null,
    },
    'rpc:cleanup_expired_unconfirmed_order_requests': { data: null, error: null },
  });
  adminHolder.client = stub.client;
  return { stub, rpcCalls };
}

describe('POST /api/v1/public/order-requests: eligibility is asked about the submitted items', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('accepts an item past the 1,000th row of the link catalog', async () => {
    const eligible = Array.from({ length: 1200 }, (_, n) => ({ item_id: id(n + 1), max_qty: null }));
    wire({ eligible });
    const res = await POST(request([{ itemId: id(1100), quantity: 1 }]));
    expect(res.status).toBe(200);
  });

  it('still accepts a shown item after a write moved it out of the first 1,000 rows', async () => {
    // 1,001 eligible; the function lists them in physical order, and the item
    // written last sits at the end: the one the data API cuts.
    const base = Array.from({ length: 1001 }, (_, n) => ({ item_id: id(n + 1), max_qty: null }));
    const moved = [...base.filter((r) => r.item_id !== id(7)), { item_id: id(7), max_qty: null }];
    wire({ eligible: moved });
    const res = await POST(request([{ itemId: id(7), quantity: 1 }]));
    expect(res.status).toBe(200);
  });

  it('asks only about the submitted ids, in an ordered read', async () => {
    const eligible = Array.from({ length: 30 }, (_, n) => ({ item_id: id(n + 1), max_qty: null }));
    const { rpcCalls } = wire({ eligible });
    await POST(
      request([
        { itemId: id(3), quantity: 1 },
        { itemId: id(9), quantity: 2 },
      ]),
    );
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.ins).toEqual([[id(3), id(9)]]);
  });

  it('keeps every id list of a full 100-line request under the address limit', async () => {
    const eligible = Array.from({ length: 300 }, (_, n) => ({ item_id: id(n + 1), max_qty: null }));
    const { rpcCalls } = wire({ eligible });
    const res = await POST(request(Array.from({ length: 100 }, (_, n) => ({ itemId: id(n + 1), quantity: 1 }))));
    expect(res.status).toBe(200);
    for (const call of rpcCalls) for (const list of call.ins) expect(list.length).toBeLessThanOrEqual(100);
  });

  it('refuses an item the function does not name, with the same words as before', async () => {
    const eligible = Array.from({ length: 1200 }, (_, n) => ({ item_id: id(n + 1), max_qty: null }));
    const { stub } = wire({ eligible });
    const res = await POST(request([{ itemId: id(5000), quantity: 1 }]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(REFUSAL);
    expect(stub.rpcCalls.map((c) => c.name)).not.toContain('insert_order_request_with_lines');
  });

  it("takes the item's cap from the function's row", async () => {
    const eligible = [{ item_id: id(1), max_qty: 5 }];
    wire({ eligible });
    const res = await POST(request([{ itemId: id(1), quantity: 6 }]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_line',
      message:
        "One of the items exceeds this form's limit of 5 per request. Please lower the quantity and submit again.",
    });
  });

  it('a read that fails refuses the submit and never treats an unread item as eligible', async () => {
    const { stub } = wire({ eligible: [{ item_id: id(1), max_qty: null }], rpcError: true });
    const res = await POST(request([{ itemId: id(1), quantity: 1 }]));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    expect(stub.rpcCalls.map((c) => c.name)).not.toContain('insert_order_request_with_lines');
  });
});

describe('what the submit still refuses, as before', () => {
  const one = [{ item_id: id(1), max_qty: null }];
  const lines = [{ itemId: id(1), quantity: 1 }];

  it('a link that is not active is a 404 and reads nothing about items', async () => {
    const { stub } = wire({ eligible: one, link: { active: false } });
    const res = await POST(request(lines));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(stub.rpcCalls.map((c) => c.name)).not.toContain('public_link_eligible_items');
  });

  it('an expired link is a 404', async () => {
    wire({ eligible: one, link: { expires_at: '2020-01-01T00:00:00Z' } });
    const res = await POST(request(lines));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('a link outside its window (not yet open, or closed) is a 404', async () => {
    wire({ eligible: one, link: { available_from: '2999-01-01T00:00:00Z' } });
    expect((await POST(request(lines))).status).toBe(404);
    wire({ eligible: one, link: { available_until: '2020-01-01T00:00:00Z' } });
    expect((await POST(request(lines))).status).toBe(404);
  });

  it('a warehouse that is not public-orderable is refused before items are read', async () => {
    const { stub } = wire({ eligible: one, orderable: false });
    const res = await POST(request(lines));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'warehouse_not_orderable' });
    expect(stub.rpcCalls.map((c) => c.name)).not.toContain('public_link_eligible_items');
  });

  it('an item the function leaves out (hidden, other warehouse, not on the link) gets the one refusal', async () => {
    wire({ eligible: one });
    const res = await POST(request([{ itemId: id(2), quantity: 1 }]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(REFUSAL);
  });

  it('a quantity above the item cap is refused with the cap in the words', async () => {
    wire({ eligible: [{ item_id: id(1), max_qty: 2 }] });
    const res = await POST(request([{ itemId: id(1), quantity: 3 }]));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'invalid_line',
      message:
        "One of the items exceeds this form's limit of 2 per request. Please lower the quantity and submit again.",
    });
  });
});
