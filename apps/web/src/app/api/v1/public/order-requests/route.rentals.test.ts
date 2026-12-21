import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

/**
 * A rental item is lent and returned through Rentals; it is not ordered. The
 * link's eligibility function does not leave it out, so this route refuses a
 * request that names one, whole, before anything is written, with the same
 * status and shape as the kit refusal. Both ways a token resolves are
 * covered: a request link, and the legacy organization token. Made-up data.
 */

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async (_key: string, _limit: number, windowMs: number) => ({
    allowed: true,
    count: 1,
    resetAt: Date.now() + windowMs,
  }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/email/order-requests', () => ({
  sendOrderRequestEmail: vi.fn(async () => undefined),
}));
const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => adminHolder.client) }));

import { POST } from './route';

const TOKEN = 'pub_token_abcdef0123456789';
const WAREHOUSE_ID = '11111111-1111-1111-1111-111111111111';
const BOOK = '22222222-2222-2222-2222-222222222222';
const RENTAL = '33333333-3333-3333-3333-333333333333';
const KIT_STOCK = '44444444-4444-4444-4444-444444444444';

function request(lines: Array<{ itemId: string; quantity: number }>) {
  return new Request('https://test.local/api/v1/public/order-requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: TOKEN,
      warehouseId: WAREHOUSE_ID,
      requesterName: 'Jane Teacher',
      requesterEmail: 'jane@school.edu',
      lines,
    }),
  }) as unknown as Parameters<typeof POST>[0];
}

const rows = [
  {
    id: BOOK,
    organization_id: 'org-1',
    name: 'Reading Primer',
    warehouse_id: WAREHOUSE_ID,
    unit_cost: 8.5,
    item_type: 'book',
    status: 'active',
    deleted_at: null,
    is_bundle: false,
    is_rental: false,
  },
  {
    id: RENTAL,
    organization_id: 'org-1',
    name: 'Projector Cart',
    warehouse_id: WAREHOUSE_ID,
    unit_cost: 60,
    item_type: 'book',
    status: 'active',
    deleted_at: null,
    is_bundle: false,
    is_rental: true,
  },
  {
    id: KIT_STOCK,
    organization_id: 'org-1',
    name: 'New Hire Bundle (assembled)',
    warehouse_id: WAREHOUSE_ID,
    unit_cost: 40,
    item_type: 'book',
    status: 'active',
    deleted_at: null,
    is_bundle: true,
    is_rental: false,
  },
];

function wire({ viaLink }: { viaLink: boolean }) {
  const stub = makeSupabaseStub({
    'public_request_links.select.maybeSingle': viaLink
      ? {
          data: {
            id: 'link-1',
            organization_id: 'org-1',
            active: true,
            expires_at: null,
            available_from: null,
            available_until: null,
            default_max_qty: null,
          },
          error: null,
        }
      : { data: null, error: null },
    'organizations.select.maybeSingle': { data: { id: 'org-1' }, error: null },
    'organization_modules.select.maybeSingle': {
      data: { module_id: 'public_requests' },
      error: null,
    },
    'warehouses.select.maybeSingle': {
      data: { id: WAREHOUSE_ID, is_public_orderable: true, organization_id: 'org-1' },
      error: null,
    },
    'rpc:public_link_eligible_items': {
      data: rows.map((r) => ({ item_id: r.id, max_qty: null })),
      error: null,
    },
    // Answers like PostgREST: only the rows the request names.
    'inventory_items.select': servedLikePostgrest(rows),
    // The header, side row and lines: one transaction (0413 review fix round).
    'rpc:insert_order_request_with_lines': {
      data: { id: 'req-1', organization_id: 'org-1', warehouse_id: WAREHOUSE_ID },
      error: null,
    },
    'rpc:cleanup_expired_unconfirmed_order_requests': { data: null, error: null },
  });
  adminHolder.client = stub.client;
  return stub;
}

const RENTAL_REFUSAL = {
  error: 'invalid_line',
  message:
    "Projector Cart is a rental item and can't be put on an order. Please remove it and submit again.",
};

function expectNothingWritten(stub: ReturnType<typeof wire>) {
  expect(stub.chainsAll.get('order_requests.insert')).toBeUndefined();
  expect(stub.chainsAll.get('order_request_lines.insert')).toBeUndefined();
  expect(stub.rpcCalls.map((c) => c.name)).not.toContain('insert_order_request_with_lines');
}

describe('POST /api/v1/public/order-requests: rental items are refused', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminHolder.client = null;
  });

  for (const viaLink of [true, false]) {
    const how = viaLink ? 'a request link' : 'the legacy organization token';

    it(`through ${how}: 400 naming the rental, and no order is written`, async () => {
      const stub = wire({ viaLink });
      const res = await POST(request([{ itemId: RENTAL, quantity: 1 }]));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(RENTAL_REFUSAL);
      expectNothingWritten(stub);
    });

    it(`through ${how}: a mixed request is refused whole`, async () => {
      const stub = wire({ viaLink });
      const res = await POST(
        request([
          { itemId: BOOK, quantity: 1 },
          { itemId: RENTAL, quantity: 2 },
        ]),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(RENTAL_REFUSAL);
      expectNothingWritten(stub);
    });

    it(`through ${how}: a kit and a rental together are refused by the kit sentence, as before`, async () => {
      const stub = wire({ viaLink });
      const res = await POST(
        request([
          { itemId: RENTAL, quantity: 1 },
          { itemId: KIT_STOCK, quantity: 1 },
        ]),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).message).toContain('is a pre-assembled kit');
      expectNothingWritten(stub);
    });

    it(`through ${how}: an order without a rental still goes through`, async () => {
      wire({ viaLink });
      const res = await POST(request([{ itemId: BOOK, quantity: 1 }]));
      expect(res.status).toBe(200);
    });
  }
});
