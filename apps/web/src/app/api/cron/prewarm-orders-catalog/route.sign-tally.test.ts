import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

/**
 * One summary line per run of the warm-up job for the item photo signer:
 * paths asked, answered from cache, signed by the batch, signed singly,
 * failed. Counts only; the answer of the route is not changed by it.
 * Made-up ids only.
 */

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/env', () => ({
  env: { CRON_SECRET: 'test-cron-secret', BACKFILL_ADMIN_SECRET: 'test-backfill-secret' },
}));
const adminClientHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(() => adminClientHolder.client),
}));

const { signerWork } = vi.hoisted(() => ({ signerWork: { on: true } }));

vi.mock('@/server/loaders/inventory-list', async () => {
  const signing = await import('@/server/services/lib/item-image-signing');
  return {
    prewarmInventoryList: vi.fn(async (organizationId: string) => {
      if (signerWork.on) {
        // What the signer does inside one prewarm: one call, 10 paths, 6 of
        // them answered by the memo or the data cache.
        signing.tallyAdd('calls');
        signing.tallyAdd('asked', 10);
        signing.tallyAdd('signedByBatch', 2);
        signing.tallyAdd('signedSingly', 1);
        signing.tallyAdd('failed', 1);
      }
      return {
        organizationId,
        warehouseKey: 'all',
        itemCount: 0,
        bookCount: 0,
        itemsMs: 0,
        booksMs: 0,
        itemsError: null,
        booksError: null,
      };
    }),
  };
});
vi.mock('@/server/loaders/orders-new-catalog', () => ({ prewarmOrdersNewCatalog: vi.fn() }));
vi.mock('@/server/loaders/orders-phone-catalog', () => ({ prewarmPhoneThumbMap: vi.fn() }));

import { prewarmInventoryList } from '@/server/loaders/inventory-list';

import { GET } from './route';

const request = (auth = 'Bearer test-cron-secret') =>
  new Request('https://test.local/api/cron/prewarm-orders-catalog', {
    headers: { authorization: auth },
  });

function stubOrgs() {
  adminClientHolder.client = makeSupabaseStub({
    'organizations.select': { data: [{ id: 'org-a' }, { id: 'org-b' }], error: null, count: 2 },
    'warehouses.select': { data: [], error: null },
  }).client;
}

beforeEach(() => {
  vi.mocked(prewarmInventoryList).mockClear();
  signerWork.on = true;
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

const signLines = () =>
  (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls
    .map((c) => String(c[0]))
    .filter((l) => l.includes('image signing'));

describe('prewarm run: the item photo signer summary line', () => {
  it('logs one line with the totals of the run', async () => {
    stubOrgs();
    const res = await GET(request());
    expect(res.status).toBe(200);
    // Each prewarm does 1 call and asks 10 paths: 2 signed by the batch, 1
    // singly, 1 failed, so 6 were answered from cache.
    const n = vi.mocked(prewarmInventoryList).mock.calls.length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(signLines()).toEqual([
      `[prewarm] image signing: calls=${n} asked=${10 * n} from_cache=${6 * n} ` +
        `signed_by_batch=${2 * n} signed_singly=${n} failed=${n}`,
    ]);
  });

  it('logs no line when the signer did no work, and none for a refused request', async () => {
    signerWork.on = false;
    stubOrgs();
    await GET(request());
    await GET(request('Bearer wrong'));
    expect(signLines()).toEqual([]);
  });

  it('the answer of the route is the same with and without signer work', async () => {
    const strip = (body: Record<string, unknown>) => ({ ...body, totalMs: 0 });
    stubOrgs();
    signerWork.on = true;
    const withWork = strip(await (await GET(request())).json());
    stubOrgs();
    signerWork.on = false;
    const without = strip(await (await GET(request())).json());
    expect(withWork).toEqual(without);
  });
});
