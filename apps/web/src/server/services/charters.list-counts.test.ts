import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { ChartersService } from './charters';

/**
 * Admin > Charters' Warehouses and Users columns (docket B90, part 2). Both
 * were to-many embeds counted in JavaScript, and PostgREST cuts every embed at
 * max_rows (1000) with no error, so each cell stopped at 1,000 (Users at the
 * distinct users among the first 1000 assignment rows). Warehouses now comes
 * from the paged links read (listPairs) and Users from a paged read of the
 * assignments, and only the Admin page asks for them (withCounts).
 */

const ORG = 'org-test';
const C1 = 'cccccccc-0000-4000-8000-000000000001';
const C2 = 'cccccccc-0000-4000-8000-000000000002';

const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function links() {
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 1200; i += 1) {
    out.push({ organization_id: ORG, warehouse_id: uid(i), charter_id: C1 });
  }
  out.push({ organization_id: ORG, warehouse_id: uid(0), charter_id: C2 });
  return out;
}

/** 1300 assignment rows on C1 over 1150 distinct users; one on C2. */
function assignments() {
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 1300; i += 1) {
    out.push({
      id: uid(20_000 + i),
      organization_id: ORG,
      user_id: i < 1150 ? uid(i) : uid(i - 1150),
      warehouse_id: i < 1150 ? uid(0) : uid(1),
      charter_id: C1,
    });
  }
  out.push({ id: uid(40_000), organization_id: ORG, user_id: uid(7), warehouse_id: uid(0), charter_id: C2 });
  return out;
}

function charters() {
  const base = {
    organization_id: ORG,
    code: null,
    description: null,
    notes: null,
    status: 'active',
    address: null,
    contact_name: null,
    contact_email: null,
    contact_phone: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  // The embeds the old select asked for, cut at 1000 as PostgREST cuts them.
  return [
    {
      ...base,
      id: C1,
      name: 'Alpha',
      warehouses: links()
        .filter((l) => l.charter_id === C1)
        .slice(0, 1000)
        .map((l) => ({ warehouse_id: l.warehouse_id })),
      users: assignments()
        .filter((a) => a.charter_id === C1)
        .slice(0, 1000)
        .map((a) => ({ user_id: a.user_id })),
    },
    {
      ...base,
      id: C2,
      name: 'Beta',
      warehouses: [{ warehouse_id: uid(0) }],
      users: [{ user_id: uid(7) }],
    },
  ];
}

function stubFor(overrides: Record<string, unknown> = {}) {
  return makeSupabaseStub({
    'charters.select': servedLikePostgrest(charters()),
    'warehouse_charters.select': servedLikePostgrest(links()),
    'user_warehouse_assignments.select': servedLikePostgrest(assignments()),
    ...(overrides as Record<string, never>),
  });
}

const svcFor = (stub: ReturnType<typeof makeSupabaseStub>) =>
  new ChartersService(makeServiceContext(stub.client) as never);

beforeEach(() => {
  ceiling.value = 10_000;
  reportError.mockClear();
});

describe('ChartersService.list withCounts', () => {
  it('counts 1200 warehouses linked to one charter', async () => {
    const list = await svcFor(stubFor()).list({ withCounts: true });
    const byId = new Map(list.map((c) => [c.id, c]));
    expect(byId.get(C1)?.warehouse_count).toBe(1200);
    expect(byId.get(C2)?.warehouse_count).toBe(1);
  });

  it('counts distinct users past 1000 assignment rows', async () => {
    const list = await svcFor(stubFor()).list({ withCounts: true });
    const byId = new Map(list.map((c) => [c.id, c]));
    expect(byId.get(C1)?.user_count).toBe(1150);
    expect(byId.get(C2)?.user_count).toBe(1);
  });

  it('gives null Warehouses cells when the links read fails, and the list still answers', async () => {
    const stub = stubFor({
      'warehouse_charters.select': { data: null, error: { message: 'upstream timeout' } },
    });
    const list = await svcFor(stub).list({ withCounts: true });
    expect(list.map((c) => c.warehouse_count)).toEqual([null, null]);
    expect(list.find((c) => c.id === C1)?.user_count).toBe(1150);
    expect(reportError).toHaveBeenCalled();
  });

  it('gives null Warehouses cells when the links read reaches its ceiling', async () => {
    ceiling.value = 1201;
    const list = await svcFor(stubFor()).list({ withCounts: true });
    expect(list.map((c) => c.warehouse_count)).toEqual([null, null]);
  });

  it('gives null Users cells when the assignments pass the ceiling', async () => {
    ceiling.value = 1300;
    const list = await svcFor(stubFor()).list({ withCounts: true });
    expect(list.map((c) => c.user_count)).toEqual([null, null]);
  });
});

describe('ChartersService.list without withCounts', () => {
  it('asks for no count embeds and reads no links or assignments', async () => {
    const stub = stubFor();
    const list = await svcFor(stub).list();
    const select = String(stub.chainArgs.get('charters.select')?.[0]?.[0] ?? '');
    expect(select).not.toMatch(/warehouse_charters/);
    expect(select).not.toMatch(/user_warehouse_assignments/);
    expect(stub.fromCalls).not.toContain('warehouse_charters');
    expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
    expect(list.map((c) => [c.warehouse_count, c.user_count])).toEqual([
      [null, null],
      [null, null],
    ]);
  });
});

describe('ChartersService.list withCounts is bounded in time', () => {
  it('stops the count reads at one overall time limit; a stopped count shows no number', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      const stub = stubFor();
      const list = await svcFor(stub).list({ withCounts: true });
      expect(list.map((c) => c.user_count)).toEqual([null, null]);
      // The warehouse links read too (review 1, S2): one limit for both.
      expect(list.map((c) => c.warehouse_count)).toEqual([null, null]);
      expect(spy).toHaveBeenCalledTimes(1);
      for (const key of ['user_warehouse_assignments.select', 'warehouse_charters.select']) {
        const chains = stub.chainsAll.get(key) ?? [];
        expect(chains.length).toBeGreaterThan(0);
        for (const methods of chains) expect(methods).toContain('abortSignal');
      }
    } finally {
      spy.mockRestore();
    }
  });
});
