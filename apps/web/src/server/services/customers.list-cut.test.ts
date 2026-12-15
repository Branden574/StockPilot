import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub, type QueryResult } from '@/test/supabase-mock';

import { CustomersService } from './customers';

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

/**
 * The Accounts page reads the newest 500 customers and the first 200 price
 * lists. One row more than each limit is read to know whether the list is cut;
 * it is never returned. Exactly the limit: not cut. One more: cut, and the
 * rows are the same first rows in the same order.
 */

const ALL_MODULES = new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'b2b_portal' as ModuleId]);

function service(results: Record<string, QueryResult>) {
  const stub = makeSupabaseStub(results);
  const ctx = makeServiceContext(stub.client, {
    organizationId: 'org-cut',
    userId: 'user-cut',
    role: 'manager',
    enabledModules: ALL_MODULES,
  });
  return { svc: new CustomersService(ctx as never), stub };
}

const customerRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `c-${i}`,
    name: `Account ${i}`,
    status: 'active',
    notes: null,
    price_list_id: null,
    created_at: '2026-09-01',
  }));
const listRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `p-${i}`, name: `List ${i}` }));

describe('CustomersService.listPage', () => {
  it('exactly 500 customers: all 500, not cut', async () => {
    const { svc } = service({ 'customers.select': { data: customerRows(500), error: null } });
    const page = await svc.listPage();
    expect(page.rows).toHaveLength(500);
    expect(page.cut).toBe(false);
  });

  it('501 customers: the first 500 in the read order, cut', async () => {
    const { svc, stub } = service({ 'customers.select': { data: customerRows(501), error: null } });
    const page = await svc.listPage();
    expect(page.rows).toHaveLength(500);
    expect(page.rows[0]!.id).toBe('c-0');
    expect(page.rows[499]!.id).toBe('c-499');
    expect(page.cut).toBe(true);
    // The read keeps its order and asks for the one extra row.
    const m = stub.chains.get('customers.select') ?? [];
    const a = stub.chainArgs.get('customers.select') ?? [];
    expect(m.map((x, i) => [x, ...(a[i] ?? [])])).toContainEqual([
      'order',
      'created_at',
      { ascending: false },
    ]);
    expect(a[m.indexOf('limit')]).toEqual([501]);
  });

  it('list() still answers the plain array of the first 500', async () => {
    const { svc } = service({ 'customers.select': { data: customerRows(501), error: null } });
    expect(await svc.list()).toHaveLength(500);
  });
});

describe('CustomersService.listPriceListsPage', () => {
  it('exactly 200 price lists: all 200, not cut', async () => {
    const { svc } = service({ 'price_lists.select': { data: listRows(200), error: null } });
    const page = await svc.listPriceListsPage();
    expect(page.rows).toHaveLength(200);
    expect(page.cut).toBe(false);
  });

  it('201 price lists: the first 200 in the read order, cut', async () => {
    const { svc, stub } = service({ 'price_lists.select': { data: listRows(201), error: null } });
    const page = await svc.listPriceListsPage();
    expect(page.rows).toHaveLength(200);
    expect(page.rows[199]!.id).toBe('p-199');
    expect(page.cut).toBe(true);
    const m = stub.chains.get('price_lists.select') ?? [];
    expect(m).toContain('order');
    expect((stub.chainArgs.get('price_lists.select') ?? [])[m.indexOf('limit')]).toEqual([201]);
  });
});
