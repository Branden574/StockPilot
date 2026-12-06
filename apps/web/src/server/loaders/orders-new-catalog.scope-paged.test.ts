import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, servedLikePostgrest, type MockCall } from '@/test/supabase-mock';

const { ceiling, reportError } = vi.hoisted(() => ({
  ceiling: { value: 10_000 },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), unstable_cache: vi.fn((fn: unknown) => fn) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { resolveCatalogScopeKey, type CatalogViewer } from './orders-new-catalog';

/**
 * The Orders > New scope key past 1000 rows (docket B90, part 4).
 *
 * rls_cat_allowed_category_ids() and rls_inv_read_warehouse_charter_ids()
 * return tables, and a GET RPC is cut at max_rows (1000) like any read, across
 * ALL of the caller's organizations and warehouses, before this code kept the
 * ones for this organization and warehouse. The key is the security filter of
 * the admin-client catalog, so it silently narrowed: a viewer with more than
 * 1000 grants saw fewer items than RLS allows. Both reads are now filtered to
 * what the key uses and paged, keeping their literal RPC names.
 */

const ORG = '00000000-0000-4000-8000-00000000000a';
const OTHER_ORG = '00000000-0000-4000-8000-00000000000b';
const WH = '00000000-0000-4000-8000-0000000000b1';
const WH2 = '00000000-0000-4000-8000-0000000000b2';
const id = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;

const viewer: CatalogViewer = { organizationId: ORG, userId: 'u-1', role: 'viewer' } as CatalogViewer;

function client(opts: {
  allowed?: Array<Record<string, unknown>>;
  pairs?: Array<Record<string, unknown>>;
  override?: Record<string, unknown>;
}) {
  return makeSupabaseStub({
    'rpc:rls_inv_read_full_warehouse_ids': { data: [], error: null },
    'rpc:rls_inv_read_assigned_warehouse_ids': { data: [WH], error: null },
    'rpc:rls_inv_read_warehouse_charter_ids': servedLikePostgrest(opts.pairs ?? []),
    'rpc:rls_cat_unrestricted_org_ids': { data: [], error: null },
    'rpc:rls_cat_allowed_category_ids': servedLikePostgrest(opts.allowed ?? []),
    ...(opts.override as Record<string, never>),
  });
}

const grants = (org: string, n: number, prefix = 'cccccccc') =>
  Array.from({ length: n }, (_, i) => ({ organization_id: org, category_id: id(prefix, i) }));

const keyCategories = (key: string) => /;k=([^;]*)$/.exec(key)![1]!.split(',').filter(Boolean);
const keyCharters = (key: string) => /;c=([^;]*);/.exec(key)![1]!.split(',').filter(Boolean);

beforeEach(() => {
  ceiling.value = 10_000;
  reportError.mockClear();
});

describe('resolveCatalogScopeKey reads every grant and charter row', () => {
  it("keeps all 1001 of the viewer's grants in this organization", async () => {
    const stub = client({ allowed: grants(ORG, 1001) });
    const key = await resolveCatalogScopeKey(viewer, WH, stub.client);
    expect(keyCategories(key)).toHaveLength(1001);
  });

  it("keeps this organization's grants when another organization's rows come first", async () => {
    const stub = client({
      allowed: [...grants(OTHER_ORG, 1200, 'dddddddd'), ...grants(ORG, 5)],
    });
    const key = await resolveCatalogScopeKey(viewer, WH, stub.client);
    expect(keyCategories(key)).toHaveLength(5);
  });

  it('keeps all 1001 charter rows at this warehouse', async () => {
    const pairs = [
      ...Array.from({ length: 1200 }, (_, i) => ({ warehouse_id: WH2, charter_id: id('eeeeeeee', i) })),
      ...Array.from({ length: 1001 }, (_, i) => ({ warehouse_id: WH, charter_id: id('ffffffff', i) })),
    ];
    const stub = client({ pairs, allowed: grants(ORG, 1) });
    const key = await resolveCatalogScopeKey(viewer, WH, stub.client);
    expect(keyCharters(key)).toHaveLength(1001);
  });

  it('filters and orders every page, with the literal names', async () => {
    const pages: MockCall[] = [];
    // Every call the result functions answer; the paged ones carry a range.
    const seen: MockCall[] = [];
    const recorder = makeSupabaseStub({
      'rpc:rls_inv_read_full_warehouse_ids': { data: [], error: null },
      'rpc:rls_inv_read_assigned_warehouse_ids': { data: [WH], error: null },
      'rpc:rls_inv_read_warehouse_charter_ids': (call: MockCall) => {
        seen.push(call);
        return servedLikePostgrest([])(call);
      },
      'rpc:rls_cat_unrestricted_org_ids': { data: [], error: null },
      'rpc:rls_cat_allowed_category_ids': (call: MockCall) => {
        seen.push(call);
        return servedLikePostgrest(grants(ORG, 1500))(call);
      },
    });
    await resolveCatalogScopeKey(viewer, WH, recorder.client);
    for (const call of seen) if (call.methods.includes('range')) pages.push(call);
    const cat = pages.filter((c) => c.table === 'rls_cat_allowed_category_ids');
    const ch = pages.filter((c) => c.table === 'rls_inv_read_warehouse_charter_ids');
    expect(cat).toHaveLength(2);
    expect(ch).toHaveLength(1);
    for (const c of cat) {
      expect(c.args[c.methods.indexOf('eq')]).toEqual(['organization_id', ORG]);
      expect(c.args[c.methods.indexOf('order')]?.[0]).toBe('category_id');
    }
    for (const c of ch) {
      expect(c.args[c.methods.indexOf('eq')]).toEqual(['warehouse_id', WH]);
      expect(c.args[c.methods.indexOf('order')]?.[0]).toBe('charter_id');
    }
  });

  it('a failed page still throws "catalog scope: <name> failed"', async () => {
    let n = 0;
    const served = servedLikePostgrest(grants(ORG, 1500));
    const stub = client({
      override: {
        'rpc:rls_cat_allowed_category_ids': (call: MockCall) => {
          if (!call.methods.includes('range')) return served(call);
          n += 1;
          return n === 2 ? { data: null, error: { message: 'boom' } } : served(call);
        },
      },
    });
    await expect(resolveCatalogScopeKey(viewer, WH, stub.client)).rejects.toThrow(
      /catalog scope: rls_cat_allowed_category_ids failed: boom/,
    );
  });

  it('a page that is not a list throws "unexpected shape"', async () => {
    const stub = client({
      override: { 'rpc:rls_cat_allowed_category_ids': { data: null, error: null } },
    });
    await expect(resolveCatalogScopeKey(viewer, WH, stub.client)).rejects.toThrow(
      /rls_cat_allowed_category_ids returned an unexpected shape/,
    );
  });

  it('past the ceiling keeps the first rows (a narrower key) and reports once', async () => {
    ceiling.value = 1200;
    const stub = client({ allowed: grants(ORG, 1300) });
    const key = await resolveCatalogScopeKey(viewer, WH, stub.client);
    expect(keyCategories(key)).toHaveLength(1200);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('owners, admins and managers make no call', async () => {
    const stub = client({});
    await expect(
      resolveCatalogScopeKey({ ...viewer, role: 'manager' } as CatalogViewer, WH, stub.client),
    ).resolves.toBe('ALL');
    expect(stub.rpcCalls).toHaveLength(0);
  });
});
