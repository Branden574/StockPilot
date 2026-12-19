import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sha256Hex } from '@/lib/token-hash';
import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';
import { reportError } from '@/lib/error-reporter';

/**
 * Migrations 0389 and 0392: a request's own public track token and its
 * requester return token live in the service-only order_request_secrets (the
 * public submit and order_return_token_ensure write them there since 0389;
 * 0392 moved every older one, same value, and nulled the order columns). The
 * public tracker and its live-location route read the side table only, so a
 * link emailed before or after 0389 keeps working (its value is in the side
 * table), and a value left in an order column authorizes nothing.
 */

const { timingSafeEqualSpy } = vi.hoisted(() => ({ timingSafeEqualSpy: vi.fn() }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const wrapped = (a: Parameters<typeof actual.timingSafeEqual>[0], b: Parameters<typeof actual.timingSafeEqual>[1]) => {
    timingSafeEqualSpy(a, b);
    return actual.timingSafeEqual(a, b);
  };
  return { ...actual, default: { ...actual, timingSafeEqual: wrapped }, timingSafeEqual: wrapped };
});

vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/client-ip', () => ({ clientIpFromRequest: () => '203.0.113.9' }));
vi.mock('@/server/services/delivery-tracking', () => ({
  getPublicDriverLocation: vi.fn(async () => ({ available: true, lat: 1, lng: 2 })),
}));
const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHolder.client }));

import { GET as LOCATION } from './location/route';
import { GET } from './route';

const ORDER_ID = '0a000000-0000-4000-8000-000000000393';
const EMAIL = 'reggie@example.com';
const SIDE_TRACK = 'a'.repeat(64);
const COLUMN_TRACK = 'b'.repeat(64);
const SIDE_RETURN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COLUMN_RETURN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function world(opts: {
  sideTrack?: string | null;
  columnTrack?: string | null;
  sideReturn?: string | null;
  columnReturn?: string | null;
  sideError?: boolean;
  /** sha256 of the org's catalog token and of one link token (review 4). */
  catalogHash?: string;
  linkHash?: string;
  /** The link row's own state (B22: a turned-off or expired link). */
  linkState?: { active: boolean; expires_at: string | null };
  /** The order's status (the map is for an order out for delivery). */
  status?: string;
  /** What the returns module read resolves to; by default the enabled row. */
  returnsModule?: { data: unknown; error: unknown };
  /** What the creating function answers (order_return_token_ensure). */
  ensure?: { data: unknown; error: unknown };
  /** What the live-code reader answers; by default the stored side token. */
  fresh?: { data: unknown; error: unknown };
  /** The order's lines; by default one line with one unit handed over. */
  fulfilled?: number;
}) {
  const order = {
    id: ORDER_ID,
    status: opts.status ?? 'completed',
    requester_email: EMAIL,
    requester_name: 'Reggie',
    notes: null,
    denied_reason: null,
    created_at: '2026-10-01T00:00:00Z',
    approved_at: null,
    packing_slip_generated_at: null,
    staged_at: null,
    in_transit_at: null,
    signed_at: null,
    completed_at: '2026-10-02T00:00:00Z',
    cancelled_at: null,
    organization_id: 'org-1',
    warehouse_id: 'wh-1',
    fulfillment_type: 'pickup',
    return_token: opts.columnReturn ?? null,
    public_track_token: opts.columnTrack ?? null,
  };
  const sideRow =
    opts.sideTrack || opts.sideReturn
      ? [{ order_request_id: ORDER_ID, public_track_token: opts.sideTrack ?? null, return_token: opts.sideReturn ?? null }]
      : [];
  const stub = makeSupabaseStub({
    // Re-pinned by 0552 (S24): the link handed out is asked for as a live code.
    'rpc:order_return_token_fresh': (opts.fresh ?? { data: opts.sideReturn ?? null, error: null }) as never,
    'rpc:order_return_token_ensure': (opts.ensure ?? { data: null, error: null }) as never,
    'order_requests.select': servedLikePostgrest([order]),
    'order_request_secrets.select': opts.sideError
      ? { data: null, error: { message: 'down' } }
      : servedLikePostgrest(sideRow),
    'organizations.select': servedLikePostgrest(
      opts.catalogHash ? [{ id: 'org-1', public_request_token_hash: opts.catalogHash }] : [],
    ),
    'public_request_links.select': servedLikePostgrest(
      opts.linkHash
        ? [
            {
              id: 'link-1',
              organization_id: 'org-1',
              token_hash: opts.linkHash,
              active: true,
              expires_at: null,
              ...opts.linkState,
            },
          ]
        : [],
    ),
    'order_request_lines.select': {
      data: [{ id: 'l1', quantity_requested: 1, quantity_fulfilled: opts.fulfilled ?? 1, returned_quantity: 0, item: { name: 'Polo' } }],
      error: null,
    },
    'warehouses.select': { data: { name: 'Warehouse A' }, error: null },
    'organization_modules.select': (opts.returnsModule ?? {
      data: { module_id: 'returns' },
      error: null,
    }) as never,
  });
  adminHolder.client = stub.client;
  return stub;
}

async function track(token: string) {
  const res = await GET(
    new NextRequest(`https://test.local/api/v1/public/order-requests/${ORDER_ID}?email=${EMAIL}&token=${token}`),
    { params: Promise.resolve({ id: ORDER_ID }) },
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function locate(token: string) {
  const res = await LOCATION(
    new NextRequest(`https://test.local/api/v1/public/order-requests/${ORDER_ID}/location?email=${EMAIL}&token=${token}`),
    { params: Promise.resolve({ id: ORDER_ID }) },
  );
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => vi.clearAllMocks());

describe('public tracker: the request track token, side table first', () => {
  it('a token written since 0389 (side table only) opens the tracker and the live location', async () => {
    world({ sideTrack: SIDE_TRACK });
    expect((await track(SIDE_TRACK)).status).toBe(200);
    expect((await locate(SIDE_TRACK)).available).toBe(true);
  });

  it('0392: a value left in the order column opens neither (the one 404 / unavailable), and neither route reads the column', async () => {
    const stub = world({ columnTrack: COLUMN_TRACK });
    expect(await track(COLUMN_TRACK)).toEqual({ status: 404, json: { error: 'not_found' } });
    expect(await locate(COLUMN_TRACK)).toEqual({ available: false });
    const headerReads = stub.chainArgsAll.get('order_requests.select') ?? [];
    expect(headerReads.length).toBe(2);
    for (const args of headerReads) {
      const columns = String(args[0]?.[0] ?? '');
      expect(columns).not.toContain('public_track_token');
      expect(columns).not.toContain('return_token');
    }
  });

  it('0392: a failed side read is no own token: the one 404, never the column', async () => {
    world({ columnTrack: COLUMN_TRACK, sideError: true });
    expect(await track(COLUMN_TRACK)).toEqual({ status: 404, json: { error: 'not_found' } });
    expect(await locate(COLUMN_TRACK)).toEqual({ available: false });
  });

  it('a token emailed before 0389 opens both once it is in the side table (0392 moved it there, same value)', async () => {
    world({ sideTrack: COLUMN_TRACK });
    expect((await track(COLUMN_TRACK)).status).toBe(200);
    expect((await locate(COLUMN_TRACK)).available).toBe(true);
  });

  it('a wrong token is the same 404 / unavailable', async () => {
    world({ sideTrack: SIDE_TRACK });
    expect(await track('c'.repeat(64))).toEqual({ status: 404, json: { error: 'not_found' } });
    expect(await locate('c'.repeat(64))).toEqual({ available: false });
  });

  it("the request's own token is compared in constant time, and a token of another length is the same 404", async () => {
    world({ sideTrack: SIDE_TRACK });
    timingSafeEqualSpy.mockClear();
    expect((await track(SIDE_TRACK)).status).toBe(200);
    expect(timingSafeEqualSpy).toHaveBeenCalledTimes(1);
    const [given, stored] = timingSafeEqualSpy.mock.calls[0] as [Buffer, Buffer];
    expect(given.toString()).toBe(SIDE_TRACK);
    expect(stored.toString()).toBe(SIDE_TRACK);
    expect(await track('a'.repeat(63))).toEqual({ status: 404, json: { error: 'not_found' } });
  });
});

describe('public tracker live location: the request token is compared in constant time', () => {
  it('the own token opens it through timingSafeEqual; a token of another length is unavailable', async () => {
    world({ sideTrack: SIDE_TRACK });
    timingSafeEqualSpy.mockClear();
    expect((await locate(SIDE_TRACK)).available).toBe(true);
    expect(timingSafeEqualSpy).toHaveBeenCalledTimes(1);
    const [given, stored] = timingSafeEqualSpy.mock.calls[0] as [Buffer, Buffer];
    expect(given.toString()).toBe(SIDE_TRACK);
    expect(stored.toString()).toBe(SIDE_TRACK);
    expect(await locate('a'.repeat(63))).toEqual({ available: false });
  });
});

describe("public tracker: the requester's return link, side table first", () => {
  it('the side token; a value left in the order column is never handed out (0392)', async () => {
    world({ sideTrack: SIDE_TRACK, sideReturn: SIDE_RETURN, columnReturn: COLUMN_RETURN });
    expect((await track(SIDE_TRACK)).json.returnPath).toBe(`/returns/request/${SIDE_RETURN}`);
    // Re-pinned by fix/tracking-page-return-link-for-completed-orders: with Returns on, a handed-over order with no stored link now gets one created, so this no-stored-link case runs with Returns off.
    world({ sideTrack: SIDE_TRACK, columnReturn: COLUMN_RETURN, returnsModule: { data: null, error: null } });
    const noSideReturn = await track(SIDE_TRACK);
    expect(noSideReturn.status).toBe(200);
    expect(noSideReturn.json.returnPath).toBeNull();
    expect(JSON.stringify(noSideReturn.json)).not.toContain(COLUMN_RETURN);
  });

  it("review 4: a read authorized by the org's catalog token or a link token shows the order but no return link", async () => {
    // Any holder of a catalog link who knows the order id and the requester's
    // email (every member does) could otherwise take the requester's return
    // token and file a return as them. The return link is the requester's own
    // credential: it goes only to a caller holding the request's own track
    // token (what the status emails embed). The requester still gets the
    // return link by email (the return prompt).
    const CATALOG = 'c'.repeat(64);
    const LINK = 'd'.repeat(64);
    world({
      sideTrack: SIDE_TRACK,
      sideReturn: SIDE_RETURN,
      catalogHash: sha256Hex(CATALOG),
      linkHash: sha256Hex(LINK),
    });
    const byCatalog = await track(CATALOG);
    expect(byCatalog.status).toBe(200);
    expect(byCatalog.json.id).toBe(ORDER_ID);
    expect(byCatalog.json.returnPath).toBeNull();
    const byLink = await track(LINK);
    expect(byLink.status).toBe(200);
    expect(byLink.json.returnPath).toBeNull();
    // The request's own track token still gets it.
    expect((await track(SIDE_TRACK)).json.returnPath).toBe(`/returns/request/${SIDE_RETURN}`);
    expect(JSON.stringify(byCatalog.json)).not.toContain(SIDE_RETURN);
  });
});

describe("public tracker: the return link and the organization's returns module", () => {
  it('the module on: the return link, and no "could not check" mark', async () => {
    world({ sideTrack: SIDE_TRACK, sideReturn: SIDE_RETURN });
    const res = await track(SIDE_TRACK);
    expect(res.json.returnPath).toBe(`/returns/request/${SIDE_RETURN}`);
    expect(res.json).not.toHaveProperty('returnPathUnavailable');
  });

  it('the module off (a read that answered with no enabled row): no return link, and no "could not check" mark', async () => {
    world({
      sideTrack: SIDE_TRACK,
      sideReturn: SIDE_RETURN,
      returnsModule: { data: null, error: null },
    });
    const res = await track(SIDE_TRACK);
    expect(res.status).toBe(200);
    expect(res.json.returnPath).toBeNull();
    expect(res.json).not.toHaveProperty('returnPathUnavailable');
  });

  it('the module state could not be read: the order is still shown, no link is handed out, and the answer says the link could not be checked', async () => {
    world({
      sideTrack: SIDE_TRACK,
      sideReturn: SIDE_RETURN,
      returnsModule: { data: null, error: { message: 'upstream timeout', code: '57014' } },
    });
    const res = await track(SIDE_TRACK);
    expect(res.status).toBe(200);
    expect(res.json.id).toBe(ORDER_ID);
    expect(res.json.returnPath).toBeNull();
    expect(res.json.returnPathUnavailable).toBe(true);
    expect(JSON.stringify(res.json)).not.toContain(SIDE_RETURN);
  });

  it('a caller who would get no return link anyway is told nothing about the module read', async () => {
    const CATALOG = 'c'.repeat(64);
    const stub = world({
      sideTrack: SIDE_TRACK,
      sideReturn: SIDE_RETURN,
      catalogHash: sha256Hex(CATALOG),
      returnsModule: { data: null, error: { message: 'upstream timeout', code: '57014' } },
    });
    const res = await track(CATALOG);
    expect(res.status).toBe(200);
    expect(res.json.returnPath).toBeNull();
    expect(res.json).not.toHaveProperty('returnPathUnavailable');
    expect(stub.fromCalls).not.toContain('organization_modules');
  });
});

// B22: /r/track accepts the token of a link that was turned off or has
// expired, on purpose (923f8350c, #110): turning a link off stops new
// requests through it; it must not strand an order already placed through it.
// The caller still needs the order id and the requester's email, and gets the
// redacted one-order view with no return link. Pinned here so an active or
// expiry filter cannot be added to either route without a product decision.
describe('public tracker: a link turned off or expired still tracks the orders placed through it', () => {
  const LINK = 'e'.repeat(64);
  for (const [name, linkState] of [
    ['a turned-off', { active: false, expires_at: null }],
    ['an expired', { active: true, expires_at: '2026-01-01T00:00:00Z' }],
  ] as const) {
    it(`${name} link's token opens the tracker and the live map, with no return link`, async () => {
      world({
        sideTrack: SIDE_TRACK,
        sideReturn: SIDE_RETURN,
        linkHash: sha256Hex(LINK),
        linkState,
        status: 'in_transit',
      });
      const res = await track(LINK);
      expect(res.status).toBe(200);
      expect(res.json.id).toBe(ORDER_ID);
      expect(res.json.returnPath).toBeNull();
      expect((await locate(LINK)).available).toBe(true);
    });
  }

  it('the email must still match: a turned-off link with another email is the one 404', async () => {
    world({ linkHash: sha256Hex(LINK), linkState: { active: false, expires_at: null } });
    const res = await GET(
      new NextRequest(
        `https://test.local/api/v1/public/order-requests/${ORDER_ID}?email=other@example.com&token=${LINK}`,
      ),
      { params: Promise.resolve({ id: ORDER_ID }) },
    );
    expect(res.status).toBe(404);
  });
});

describe('public tracker: a completed order with no return link gets one when the own track token reads it', () => {
  const NEW_RETURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const ensureCalls = (stub: ReturnType<typeof world>) => stub.rpcCalls.filter((c) => c.name === 'order_return_token_ensure');
  const gone = { data: null, error: { message: 'down' } };

  it('every condition holds: the link is created once (for this order) and shown, with no "could not check" mark', async () => {
    const stub = world({
      sideTrack: SIDE_TRACK,
      ensure: { data: NEW_RETURN, error: null },
      fresh: { data: NEW_RETURN, error: null },
    });
    const res = await track(SIDE_TRACK);
    expect(res.status).toBe(200);
    expect(res.json.returnPath).toBe(`/returns/request/${NEW_RETURN}`);
    expect(res.json).not.toHaveProperty('returnPathUnavailable');
    expect(ensureCalls(stub)).toEqual([{ name: 'order_return_token_ensure', args: { p_order_id: ORDER_ID } }]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('the legacy delivered status behaves like completed', async () => {
    const stub = world({
      sideTrack: SIDE_TRACK,
      status: 'delivered',
      ensure: { data: NEW_RETURN, error: null },
      fresh: { data: NEW_RETURN, error: null },
    });
    expect((await track(SIDE_TRACK)).json.returnPath).toBe(`/returns/request/${NEW_RETURN}`);
    expect(ensureCalls(stub)).toHaveLength(1);
  });

  it('a second read finds the stored link and creates nothing', async () => {
    const stub = world({
      sideTrack: SIDE_TRACK,
      sideReturn: NEW_RETURN,
      ensure: { data: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', error: null },
    });
    const res = await track(SIDE_TRACK);
    expect(res.json.returnPath).toBe(`/returns/request/${NEW_RETURN}`);
    expect(ensureCalls(stub)).toEqual([]);
  });

  it('a catalog or shared-link read gets no link and creates nothing', async () => {
    const CATALOG = 'c'.repeat(64);
    const LINK = 'd'.repeat(64);
    const stub = world({
      sideTrack: SIDE_TRACK,
      catalogHash: sha256Hex(CATALOG),
      linkHash: sha256Hex(LINK),
      ensure: { data: NEW_RETURN, error: null },
      fresh: { data: NEW_RETURN, error: null },
    });
    for (const t of [CATALOG, LINK]) {
      const res = await track(t);
      expect(res.status).toBe(200);
      expect(res.json.returnPath).toBeNull();
      expect(JSON.stringify(res.json)).not.toContain(NEW_RETURN);
    }
    expect(ensureCalls(stub)).toEqual([]);
    expect(stub.rpcCalls).toEqual([]);
  });

  it('Returns off: no link and nothing created', async () => {
    const stub = world({
      sideTrack: SIDE_TRACK,
      returnsModule: { data: null, error: null },
      ensure: { data: NEW_RETURN, error: null },
    });
    const res = await track(SIDE_TRACK);
    expect(res.json.returnPath).toBeNull();
    expect(res.json).not.toHaveProperty('returnPathUnavailable');
    expect(ensureCalls(stub)).toEqual([]);
  });

  it('the Returns state could not be read: no link and nothing created, and the failure is reported', async () => {
    const stub = world({
      sideTrack: SIDE_TRACK,
      returnsModule: { data: null, error: { message: 'upstream timeout', code: '57014' } },
      ensure: { data: NEW_RETURN, error: null },
    });
    const res = await track(SIDE_TRACK);
    expect(res.status).toBe(200);
    expect(res.json.returnPath).toBeNull();
    expect(ensureCalls(stub)).toEqual([]);
    expect(res.json).not.toHaveProperty('returnPathUnavailable');
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('no unit handed over: no link and nothing created, and Returns is not even read', async () => {
    const stub = world({ sideTrack: SIDE_TRACK, fulfilled: 0, ensure: { data: NEW_RETURN, error: null } });
    const res = await track(SIDE_TRACK);
    expect(res.json.returnPath).toBeNull();
    expect(ensureCalls(stub)).toEqual([]);
    expect(stub.fromCalls).not.toContain('organization_modules');
  });

  for (const status of ['approved', 'staged_for_pickup', 'in_transit', 'cancelled', 'denied']) {
    it(`an order that is ${status}: no link and nothing created`, async () => {
      const stub = world({ sideTrack: SIDE_TRACK, status, ensure: { data: NEW_RETURN, error: null } });
      const res = await track(SIDE_TRACK);
      expect(res.status).toBe(200);
      expect(res.json.returnPath).toBeNull();
      expect(ensureCalls(stub)).toEqual([]);
      expect(stub.fromCalls).not.toContain('organization_modules');
    });
  }

  for (const [name, ensure] of [
    ['answers with an error', gone],
    ['answers with nothing', { data: null, error: null }],
    ['answers with something that is not a code', { data: 'not-a-code', error: null }],
  ] as const) {
    it(`the creating function ${name}: the link is left out, the page is told to offer "Check again", the failure is reported, and the rest is still served`, async () => {
      const stub = world({ sideTrack: SIDE_TRACK, ensure, fresh: { data: null, error: null } });
      const res = await track(SIDE_TRACK);
      expect(res.status).toBe(200);
      expect(res.json.id).toBe(ORDER_ID);
      expect((res.json.lines as unknown[]).length).toBe(1);
      expect(res.json.returnPath).toBeNull();
      expect(res.json.returnPathUnavailable).toBe(true);
      expect(ensureCalls(stub)).toHaveLength(1);
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({ tag: 'public.order-read.return-link-create', organizationId: 'org-1' });
    });
  }

  it('the creating function throws: the same signal, and the answer is still 200', async () => {
    const stub = world({ sideTrack: SIDE_TRACK, ensure: { data: null, error: null } });
    (stub.client as unknown as { rpc: (n: string) => unknown }).rpc = ((name: string) => {
      stub.rpcCalls.push({ name, args: {} });
      if (name === 'order_return_token_ensure') throw new Error('network');
      return Promise.resolve({ data: null, error: null });
    }) as never;
    const res = await track(SIDE_TRACK);
    expect(res.status).toBe(200);
    expect(res.json.returnPath).toBeNull();
    expect(res.json.returnPathUnavailable).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('the link is created only after Returns is read: the module read comes first', async () => {
    const stub = world({
      sideTrack: SIDE_TRACK,
      ensure: { data: NEW_RETURN, error: null },
      fresh: { data: NEW_RETURN, error: null },
    });
    await track(SIDE_TRACK);
    expect(stub.fromCalls).toContain('organization_modules');
    expect(ensureCalls(stub)).toHaveLength(1);
  });
});
