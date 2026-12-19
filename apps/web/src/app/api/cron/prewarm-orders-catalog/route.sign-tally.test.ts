import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

/**
 * One summary line per run of the warm-up job for the item photo signer:
 * batch calls with paths asked and answered, single calls and failed ones. Counts only; the answer of the route is not changed by it.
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
  const signing = await import('@/server/services/lib/sign-tally');
  return {
    prewarmInventoryList: vi.fn(async (organizationId: string) => {
      if (signerWork.on) {
        // What signing does inside one prewarm: 1 batch call asking 10 paths
        // and getting 9 back, then 2 single calls of which 1 failed.
        signing.tallyAdd('batchCalls');
        signing.tallyAdd('batchAsked', 10);
        signing.tallyAdd('batchAnswered', 9);
        signing.tallyAdd('singleCalls', 2);
        signing.tallyAdd('singleFailed');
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
    const n = vi.mocked(prewarmInventoryList).mock.calls.length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(signLines()).toEqual([
      `[prewarm] image signing: batch_calls=${n} batch_asked=${10 * n} ` +
        `batch_answered=${9 * n} single_calls=${2 * n} single_failed=${n}`,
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
