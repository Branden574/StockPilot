import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

/**
 * The photo map is signed for exactly the items the public page shows: the
 * first 500 by display name of the link's whole eligible set (the page's own
 * rule), not the first 500 of the eligibility function's own order. No new
 * parameter widens what an anonymous caller can ask about.
 */

const { admin, signed, checkRateLimit } = vi.hoisted(() => ({
  admin: { current: null as unknown },
  signed: { ids: [] as string[][] },
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, resetAt: Date.now() + 3_600_000 })),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}), reportDegradedRead: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin.current }));
vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: class {
    async primaryMasterUrlsForItems(ids: string[]) {
      signed.ids.push(ids);
      return new Map(ids.map((i) => [i, `https://signed.example/${i}`]));
    }
  },
}));

const ORG = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const WH = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const LINK = '2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({
    id: id(i + 1),
    organization_id: ORG,
    name: `Item ${String(n - i).padStart(5, '0')}`,
    public_display_name: null,
  }));
  const stub = makeSupabaseStub({
    'public_request_links.select': {
      data: { id: LINK, organization_id: ORG, active: true, expires_at: null, available_from: null, available_until: null },
      error: null,
    },
    'organization_modules.select': { data: { module_id: 'public_requests' }, error: null },
    'warehouses.select': { data: { id: WH }, error: null },
    'rpc:public_link_eligible_items': servedLikePostgrest(rows.map((r) => ({ item_id: r.id, max_qty: null }))),
    'inventory_items.select': servedLikePostgrest(rows),
  });
  admin.current = stub.client;
  return stub;
}

async function get(query: string) {
  const { GET } = await import('./route');
  return GET(
    new NextRequest(`http://localhost/api/v1/public/catalog-thumbnails?${query}`, {
      headers: { 'x-real-ip': '203.0.113.7' },
    }),
  );
}

beforeEach(() => {
  vi.resetModules();
  signed.ids = [];
  checkRateLimit.mockClear();
});

describe('GET /api/v1/public/catalog-thumbnails signs the page set', () => {
  it('with 1,200 eligible, signs the 500 first by name, which are the last 500 ids here', async () => {
    world(1200);
    const res = await get(`token=link-ref&warehouseId=${WH}`);
    expect(res.status).toBe(200);
    const urls = Object.keys(((await res.json()) as { urls: Record<string, string> }).urls).sort();
    expect(urls).toEqual(Array.from({ length: 500 }, (_, k) => id(701 + k)).sort());
  });

  it('signs nothing for an id the caller names: the query has no such parameter', async () => {
    world(700);
    await get(`token=link-ref&warehouseId=${WH}&ids=${id(1)},${id(2)}&itemId=${id(1)}`);
    const flat = signed.ids.flat();
    expect(flat).toHaveLength(500);
    expect(flat).not.toContain(id(1));
    expect(flat).not.toContain(id(2));
  });

  it('with 500 or fewer eligible, reads no item names at all', async () => {
    const stub = world(500);
    const res = await get(`token=link-ref&warehouseId=${WH}`);
    expect(res.status).toBe(200);
    expect(signed.ids.flat()).toHaveLength(500);
    expect(stub.fromCalls).not.toContain('inventory_items');
  });

  it('answers unavailable, never a partial map, when a page of the read fails', async () => {
    const stub = world(1200);
    void stub;
    admin.current = makeSupabaseStub({
      'public_request_links.select': {
        data: { id: LINK, organization_id: ORG, active: true, expires_at: null, available_from: null, available_until: null },
        error: null,
      },
      'organization_modules.select': { data: { module_id: 'public_requests' }, error: null },
      'warehouses.select': { data: { id: WH }, error: null },
      'rpc:public_link_eligible_items': { data: null, error: { message: 'boom' } },
    }).client;
    const res = await get(`token=link-ref&warehouseId=${WH}`);
    expect(res.status).toBe(503);
    expect(signed.ids).toEqual([]);
  });
});
