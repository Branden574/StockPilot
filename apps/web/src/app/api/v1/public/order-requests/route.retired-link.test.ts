import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

/**
 * A request link that was removed answers the submit route exactly like a
 * token that never existed: the same status and the same body. The link is
 * the organization's General request link, whose hash the organization row
 * also carries (0261); the removal goes through PublicLinksService.remove
 * against one small in-memory table set that honours each query's filters,
 * then the route is asked with the removed token and with an unknown one.
 */

const checkRateLimitMock = vi.fn(async (_key: string, _limit: number, windowMs: number) => ({
  allowed: true,
  count: 1,
  resetAt: Date.now() + windowMs,
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: (key: string, limit: number, windowMs: number) =>
    checkRateLimitMock(key, limit, windowMs),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/email/order-requests', () => ({
  sendOrderRequestEmail: vi.fn(async () => undefined),
}));
vi.mock('next/cache', () => ({
  unstable_cache: vi.fn((fn: unknown) => fn),
  revalidateTag: vi.fn(),
}));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined) }));

const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => adminHolder.client),
}));

import { PublicLinksService } from '@/server/services/public-links';

import { POST } from './route';

const ORG_ID = 'org-test';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const WAREHOUSE_ID = '11111111-1111-1111-1111-111111111111';
const ITEM_ID = '22222222-2222-2222-2222-222222222222';
const OLD_TOKEN = '3'.repeat(64);
const UNKNOWN_TOKEN = '4'.repeat(64);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

interface Db {
  orgHash: string | null;
  link: { id: string; organization_id: string; token_hash: string } | null;
}

function eqFilters(call: MockCall): Map<string, unknown> {
  const out = new Map<string, unknown>();
  call.methods.forEach((m, i) => {
    if (m === 'eq') {
      const [col, val] = call.args[i] as [string, unknown];
      out.set(col, val);
    }
  });
  return out;
}

function linkMatches(db: Db, f: Map<string, unknown>): boolean {
  if (!db.link) return false;
  for (const [col, val] of f) {
    if ((db.link as unknown as Record<string, unknown>)[col] !== val) return false;
  }
  return true;
}

function results(db: Db) {
  return {
    'public_request_links.select': (call: MockCall) => ({
      data: linkMatches(db, eqFilters(call))
        ? [
            {
              ...db.link!,
              name: 'General request link',
              active: true,
              expires_at: null,
              available_from: null,
              available_until: null,
              include_public_pool: false,
              books_enabled: true,
              items_enabled: false,
              default_max_qty: null,
            },
          ]
        : [],
      error: null,
    }),
    'public_request_links.delete': (call: MockCall) => {
      if (!linkMatches(db, eqFilters(call))) return { data: [], error: null };
      const id = db.link!.id;
      db.link = null;
      return { data: [{ id }], error: null };
    },
    'organizations.select': (call: MockCall) => {
      const f = eqFilters(call);
      const hit =
        (!f.has('id') || f.get('id') === ORG_ID) &&
        (!f.has('public_request_token_hash') || f.get('public_request_token_hash') === db.orgHash);
      return { data: hit ? [{ id: ORG_ID }] : [], error: null };
    },
    'organizations.update': (call: MockCall) => {
      const f = eqFilters(call);
      if (f.get('id') !== ORG_ID || f.get('public_request_token_hash') !== db.orgHash) {
        return { data: [], error: null };
      }
      const i = call.methods.indexOf('update');
      db.orgHash = (
        call.args[i]![0] as { public_request_token_hash: string | null }
      ).public_request_token_hash;
      return { data: [{ id: ORG_ID }], error: null };
    },
    'organization_modules.select': { data: [{ module_id: 'public_requests' }], error: null },
  };
}

function submit(token: string) {
  return POST(
    new Request('https://test.local/api/v1/public/order-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        warehouseId: WAREHOUSE_ID,
        requesterName: 'Sam Example',
        requesterEmail: 'sam@example.test',
        lines: [{ itemId: ITEM_ID, quantity: 1 }],
      }),
    }) as unknown as Parameters<typeof POST>[0],
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/v1/public/order-requests — a removed request link', () => {
  it('answers the removed General link token exactly like an unknown token', async () => {
    const db: Db = {
      orgHash: sha256(OLD_TOKEN),
      link: { id: LINK_ID, organization_id: ORG_ID, token_hash: sha256(OLD_TOKEN) },
    };
    const userStub = makeSupabaseStub(results(db));
    const adminStub = makeSupabaseStub(results(db));
    adminHolder.client = adminStub.client;

    await new PublicLinksService(
      makeServiceContext(userStub.client, { organizationId: ORG_ID }),
    ).remove(LINK_ID);

    const retired = await submit(OLD_TOKEN);
    const unknown = await submit(UNKNOWN_TOKEN);

    expect(retired.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await retired.json()).toEqual(await unknown.json());
    // Both reads ran for the removed token: the links table, then the
    // organization row, and neither matched.
    const orgReads = adminStub.chainArgsAll.get('organizations.select') ?? [];
    expect(orgReads.some((a) => a.some((x) => x[1] === sha256(OLD_TOKEN)))).toBe(true);
  });
});
