import { describe, expect, it } from 'vitest';

import {
  callArgs,
  countedLikePostgrest,
  makeServiceContext,
  makeSupabaseStub,
  type MockCall,
} from '@/test/supabase-mock';

import { PRODUCT_GROUPS_MAX_PAGE, ProductGroupsService } from './product-groups';

/**
 * Inventory > Product groups showed the first 100 groups by name with no
 * notice, no next page and no search box, so a later group could not be
 * opened, archived or restored there (docket B90, part 3). listPage reads one
 * page of 100 with an exact count, so the page can say how many there are and
 * link to the rest. list() is unchanged (the phone's picker calls it).
 */

const ORG = 'org-test';

function group(i: number, over: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    organization_id: ORG,
    name: `Group ${String(i).padStart(4, '0')}`,
    brand: null,
    model: null,
    style_number: null,
    team: null,
    status: 'active',
    deleted_at: null,
    ...over,
  };
}

const groups = (n: number) => Array.from({ length: n }, (_, i) => group(i + 1));

const SPORTS = new Set(['inventory', 'sports']);

function svcFor(rows: Array<Record<string, unknown>>, ctxOver: Record<string, unknown> = {}) {
  const stub = makeSupabaseStub({ 'product_groups.select': countedLikePostgrest(rows) });
  const ctx = { ...makeServiceContext(stub.client), enabledModules: SPORTS, ...ctxOver };
  return { stub, svc: new ProductGroupsService(ctx as never) };
}

const names = (r: { groups: Array<{ name: string }> }) => r.groups.map((g) => g.name);

describe('ProductGroupsService.listPage', () => {
  it('reads 100 a page with the total', async () => {
    const { svc } = svcFor(groups(340));
    const first = await svc.listPage({ page: 1 });
    expect(first).toMatchObject({ total: 340, page: 1, pageSize: 100 });
    expect(first.groups).toHaveLength(100);
    expect(names(first)[0]).toBe('Group 0001');
    const fourth = await svc.listPage({ page: 4 });
    expect(fourth.page).toBe(4);
    expect(names(fourth)).toEqual(groups(340).slice(300).map((g) => g.name));
  });

  it('clamps a page past the end to the last page (PostgREST refuses it with PGRST103)', async () => {
    const { svc } = svcFor(groups(340));
    const res = await svc.listPage({ page: 9 });
    expect(res.page).toBe(4);
    expect(res.total).toBe(340);
    expect(res.groups).toHaveLength(40);
  });

  it('clamps a page that starts exactly at the total (archiving the last group of a page)', async () => {
    // 101 groups on ?page=2, then one is archived: 100 left, page 2 starts at 100.
    const rows = groups(101);
    rows[100] = { ...rows[100]!, status: 'archived' };
    const { svc } = svcFor(rows);
    const res = await svc.listPage({ page: 2 });
    expect(res.page).toBe(1);
    expect(res.total).toBe(100);
    expect(res.groups).toHaveLength(100);
  });

  it('answers page 1 with no groups when there are none', async () => {
    const { svc } = svcFor([]);
    await expect(svc.listPage({ page: 1 })).resolves.toMatchObject({ groups: [], total: 0, page: 1 });
  });

  it('reads the archived view and a search, ordered by name then id', async () => {
    const rows = [
      ...groups(5),
      group(50, { name: 'Pegasus Kids', status: 'archived' }),
      group(51, { name: 'Other', brand: 'pegasus co', status: 'archived' }),
      group(52, { name: 'Zeta', status: 'archived' }),
      group(53, { name: 'Pegasus Deleted', status: 'archived', deleted_at: '2026-01-01T00:00:00Z' }),
      group(54, { name: 'Pegasus Elsewhere', status: 'archived', organization_id: 'org-other' }),
    ];
    const { stub, svc } = svcFor(rows);
    const res = await svc.listPage({ page: 1, status: 'archived', search: 'pegasus' });
    expect(names(res)).toEqual(['Other', 'Pegasus Kids']);
    expect(res.total).toBe(2);
    const methods = stub.chainsAll.get('product_groups.select')![0]!;
    const args = stub.chainArgsAll.get('product_groups.select')![0]!;
    const call: MockCall = { table: 'product_groups', op: 'select', methods, args };
    expect(callArgs(call, 'select')?.[1]).toEqual({ count: 'exact' });
    const orders = methods.flatMap((m, i) => (m === 'order' ? [args[i]![0]] : []));
    expect(orders).toEqual(['name', 'id']);
    expect(callArgs(call, 'range')).toEqual([0, 99]);
  });

  it('checks the sports module before any read', async () => {
    const { stub, svc } = svcFor(groups(3), { enabledModules: new Set() });
    await expect(svc.listPage({ page: 1 })).rejects.toBeTruthy();
    expect(stub.fromCalls).toEqual([]);
  });

  it('reads a page that is not a whole positive number as page 1, and bounds a huge one', async () => {
    const { svc } = svcFor(groups(150));
    for (const bad of [Number.NaN, -3, 0, 1.5]) {
      const res = await svc.listPage({ page: bad });
      expect(res.page).toBe(1);
    }
    const { stub, svc: svc2 } = svcFor(groups(150));
    const huge = await svc2.listPage({ page: 1e12 });
    // The first read asked for the bounded page, then the last page was read.
    const firstRange = callArgs(
      {
        table: 'product_groups',
        op: 'select',
        methods: stub.chainsAll.get('product_groups.select')![0]!,
        args: stub.chainArgsAll.get('product_groups.select')![0]!,
      },
      'range',
    );
    expect(firstRange).toEqual([(PRODUCT_GROUPS_MAX_PAGE - 1) * 100, PRODUCT_GROUPS_MAX_PAGE * 100 - 1]);
    expect(huge.page).toBe(2);
    expect(huge.groups).toHaveLength(50);
  });

  it('throws on a failed read', async () => {
    const stub = makeSupabaseStub({
      'product_groups.select': { data: null, error: { message: 'boom' } },
    });
    const svc = new ProductGroupsService({
      ...makeServiceContext(stub.client),
      enabledModules: SPORTS,
    } as never);
    await expect(svc.listPage({ page: 1 })).rejects.toMatchObject({ code: 'internal_error' });
  });
});
