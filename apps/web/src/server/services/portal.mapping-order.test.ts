import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Which customer the portal opens for an account that has several mappings.
 *
 * The rule: among the account's ACCEPTED mappings (at active customers) the
 * EARLIEST acceptance is opened, and a mapping whose portal is off or whose
 * plan does not allow it is passed over for the next accepted one. A mapping
 * that is only invited is opened when the account has no accepted mapping at
 * all (the newest invite alone), and opening it stamps its acceptance; an
 * accepted mapping is never displaced by an invited one. A read that fails
 * throws the try-again error (it is never "off").
 *
 * The fake database below honours filter, order, limit and `in`, so the
 * choice is asserted on what the code asks for AND on what it picks.
 * Made-up people and organizations only.
 */

const USER = '11111111-2222-4333-8444-555555555555';
const ORG_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const ORG_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const CUST_A1 = 'a1a1a1a1-0000-4000-8000-000000000001';
const CUST_A2 = 'a2a2a2a2-0000-4000-8000-000000000002';
const CUST_B1 = 'b1b1b1b1-0000-4000-8000-000000000003';
const CUST_B2 = 'b2b2b2b2-0000-4000-8000-000000000004';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  db: {} as Record<string, Row[]>,
  calls: [] as Array<{ table: string; kind: string; args: unknown[] }>,
  failures: {} as Record<string, { message: string; code: string }>,
  updates: [] as Array<{ table: string; patch: Row; eqs: Array<[string, unknown]>; isNull: string[] }>,
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: USER, factors: [] } }, error: null }) },
  }),
}));
vi.mock('@/lib/auth/account-status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/account-status')>()),
  loadAccountStatus: async () => 'active',
}));
vi.mock('@/lib/auth/step-up-gate', () => ({ stepUpIsOwedByUser: async () => false }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));
vi.mock('@/server/services/returns-requester', () => ({
  trackingRowsForOrders: vi.fn(async () => new Map()),
}));

function time(v: unknown): number {
  return Date.parse(String(v));
}

function builder(table: string) {
  const eqs: Array<[string, unknown]> = [];
  const ins: Array<[string, unknown[]]> = [];
  const isNull: string[] = [];
  const orders: Array<{ col: string; ascending: boolean; nullsFirst: boolean }> = [];
  let limit: number | null = null;
  let patch: Row | null = null;
  const record = (kind: string, ...args: unknown[]) => state.calls.push({ table, kind, args });

  const rows = (): Row[] => {
    let out = (state.db[table] ?? []).map((r) => ({ ...r }));
    if (table === 'customer_users') {
      // The embedded customer: attached to each row; `!inner` plus a filter on
      // it drops the mapping itself.
      out = out
        .map((r) => ({
          ...r,
          customer: (state.db.customers ?? []).find((c) => c.id === r.customer_id) ?? null,
        }))
        .filter((r) => r.customer);
    }
    for (const [col, val] of eqs) {
      out = out.filter((r) => {
        const [head, tail] = col.split('.');
        const v = tail ? (r[head!] as Row | null)?.[tail] : r[col];
        return v === val;
      });
    }
    for (const [col, vals] of ins) out = out.filter((r) => vals.includes(r[col]));
    for (const col of isNull) out = out.filter((r) => (r[col] ?? null) === null);
    for (const o of [...orders].reverse()) {
      out.sort((a, b) => {
        const av = a[o.col];
        const bv = b[o.col];
        if ((av ?? null) === null || (bv ?? null) === null) {
          if ((av ?? null) === (bv ?? null)) return 0;
          return ((av ?? null) === null) === o.nullsFirst ? -1 : 1;
        }
        const cmp =
          typeof av === 'string' && !Number.isNaN(time(av)) && /\d{4}-/.test(av)
            ? time(av) - time(bv)
            : String(av).localeCompare(String(bv));
        return o.ascending ? cmp : -cmp;
      });
    }
    return limit === null ? out : out.slice(0, limit);
  };
  const answer = () => {
    const failure = state.failures[table];
    return failure ? { data: null, error: failure } : { data: rows(), error: null };
  };

  const q: Record<string, unknown> = {
    select: (cols: string) => (record('select', cols), q),
    eq: (col: string, val: unknown) => (record('eq', col, val), eqs.push([col, val]), q),
    in: (col: string, vals: unknown[]) => (record('in', col, vals), ins.push([col, vals]), q),
    is: (col: string, val: unknown) => (record('is', col, val), val === null && isNull.push(col), q),
    order: (col: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) => {
      record('order', col, opts);
      // PostgREST: ascending puts nulls last and descending puts them first
      // unless nullsFirst says otherwise.
      const ascending = opts?.ascending ?? true;
      orders.push({ col, ascending, nullsFirst: opts?.nullsFirst ?? !ascending });
      return q;
    },
    limit: (n: number) => (record('limit', n), (limit = n), q),
    update: (p: Row) => {
      record('update', p);
      patch = p;
      return q;
    },
    maybeSingle: async () => {
      const a = answer();
      return a.error ? a : { data: (a.data as Row[])[0] ?? null, error: null };
    },
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      if (patch) {
        state.updates.push({ table, patch, eqs: [...eqs], isNull: [...isNull] });
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      }
      return Promise.resolve(answer()).then(resolve, reject);
    },
  };
  return q;
}

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ from: (name: string) => builder(name) }),
}));

import { ModulesUnavailableError } from '@/lib/modules/module-state';

import { PORTAL_MAPPINGS_TRIED_MAX, resolvePortalContext } from './portal';

const customer = (id: string, org: string, status = 'active'): Row => ({
  id,
  name: `Customer ${id.slice(0, 2)}`,
  status,
  organization_id: org,
  price_list_id: null,
});
const mapping = (customerId: string, acceptedAt: string | null, invitedAt: string): Row => ({
  customer_id: customerId,
  user_id: USER,
  email: 'buyer@example.test',
  accepted_at: acceptedAt,
  invited_at: invitedAt,
});

function seed(opts: {
  mappings: Row[];
  customers?: Row[];
  off?: string[];
  planOff?: string[];
}) {
  const orgs = [ORG_A, ORG_B];
  state.db = {
    customer_users: opts.mappings,
    customers: opts.customers ?? [
      customer(CUST_A1, ORG_A),
      customer(CUST_A2, ORG_A),
      customer(CUST_B1, ORG_B),
      customer(CUST_B2, ORG_B),
    ],
    organization_modules: orgs
      .filter((o) => !(opts.off ?? []).includes(o))
      .map((o) => ({ organization_id: o, module_id: 'b2b_portal', enabled: true, settings: null })),
    organizations: orgs.map((o) => ({
      id: o,
      name: o === ORG_A ? 'Supplier A' : 'Supplier B',
      logo_url: null,
      plan: null,
      access_tier: (opts.planOff ?? []).includes(o) ? 'free' : 'business',
    })),
  };
}

beforeEach(() => {
  state.db = {};
  state.calls = [];
  state.failures = {};
  state.updates = [];
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('resolvePortalContext: the customer chosen among several mappings', () => {
  it('one accepted mapping: that customer opens, nothing is stamped', async () => {
    seed({ mappings: [mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z')] });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A1, organizationId: ORG_A });
    expect(state.updates).toEqual([]);
  });

  it('one invited mapping: that customer opens and its acceptance is stamped once', async () => {
    seed({ mappings: [mapping(CUST_A1, null, '2026-09-01T00:00:00Z')] });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A1 });
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      table: 'customer_users',
      eqs: [
        ['customer_id', CUST_A1],
        ['user_id', USER],
      ],
      isNull: ['accepted_at'],
    });
  });

  it('two accepted mappings in one workspace: the earliest acceptance opens, whichever was invited last', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-11-01T00:00:00Z', '2026-10-30T00:00:00Z'),
        mapping(CUST_A2, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A2 });
    expect(state.updates).toEqual([]);
  });

  it('accepted mappings in two workspaces: the earliest acceptance opens, and the later invite does not displace it', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, '2026-12-01T00:00:00Z', '2026-11-30T00:00:00Z'),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A1, organizationId: ORG_A });
  });

  it('acceptance times are compared as times, not as text (an offset spelling does not reorder them)', async () => {
    seed({
      mappings: [
        // 2026-10-01 01:00Z written with an offset sorts after "2026-10-01T00:30:00Z" as text.
        mapping(CUST_A1, '2026-10-01T00:30:00+00:00', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, '2026-10-01T02:00:00+03:00', '2026-09-02T00:00:00Z'),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_B1 });
  });

  it('two acceptances at the same instant: the lower customer id opens, the same every time', async () => {
    seed({
      mappings: [
        mapping(CUST_B1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A1 });
  });

  it('an accepted mapping is never displaced by a newer invite, and a newer invite is not stamped', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, null, '2026-12-05T00:00:00Z'),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A1 });
    expect(state.updates).toEqual([]);
  });

  it('only invited mappings: the newest invite alone opens and only it is stamped', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, null, '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, null, '2026-11-01T00:00:00Z'),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_B1 });
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]!.eqs).toContainEqual(['customer_id', CUST_B1]);
  });

  it('only invited mappings and the newest one has its portal off: null, and the older invite is not opened or stamped', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, null, '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, null, '2026-11-01T00:00:00Z'),
      ],
      off: [ORG_B],
    });
    expect(await resolvePortalContext()).toBeNull();
    expect(state.updates).toEqual([]);
  });

  it('the earliest accepted mapping has its portal off: the next accepted one opens', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-10-30T00:00:00Z'),
        mapping(CUST_B1, '2026-11-01T00:00:00Z', '2026-09-01T00:00:00Z'),
      ],
      off: [ORG_A],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_B1 });
  });

  it('the earliest accepted mapping is on a plan without the portal: the next accepted one opens', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-10-30T00:00:00Z'),
        mapping(CUST_B1, '2026-11-01T00:00:00Z', '2026-09-01T00:00:00Z'),
      ],
      planOff: [ORG_A],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_B1 });
  });

  it('every accepted mapping has its portal off: null, and an invited mapping elsewhere is not opened instead', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, null, '2026-12-01T00:00:00Z'),
      ],
      off: [ORG_A],
    });
    expect(await resolvePortalContext()).toBeNull();
    expect(state.updates).toEqual([]);
  });

  it('an archived customer is passed over: the next accepted mapping opens', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, '2026-11-01T00:00:00Z', '2026-10-30T00:00:00Z'),
      ],
      customers: [
        customer(CUST_A1, ORG_A, 'archived'),
        customer(CUST_B1, ORG_B),
      ],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_B1 });
  });

  it('an archived customer is no mapping at all: its acceptance does not keep an invited mapping from opening', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, null, '2026-12-01T00:00:00Z'),
      ],
      customers: [customer(CUST_A1, ORG_A, 'archived'), customer(CUST_B1, ORG_B)],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_B1 });
  });

  it('no mapping at all: null', async () => {
    seed({ mappings: [] });
    expect(await resolvePortalContext()).toBeNull();
  });
});

describe('resolvePortalContext: reads that fail are never "off"', () => {
  const two = () =>
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, '2026-11-01T00:00:00Z', '2026-10-30T00:00:00Z'),
      ],
    });

  it.each(['customer_users', 'organization_modules', 'organizations'])(
    'a failed %s read throws the try-again error, logs the code only, and stamps nothing',
    async (tableName) => {
      two();
      state.failures[tableName] = { message: 'upstream timeout', code: '57014' };
      await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
      for (const call of vi.mocked(console.error).mock.calls)
        for (const arg of call) expect(String(arg)).not.toContain('upstream timeout');
      expect(state.updates).toEqual([]);
    },
  );

  it('a failed read in the pending-only case throws as well', async () => {
    seed({ mappings: [mapping(CUST_A1, null, '2026-09-01T00:00:00Z')] });
    state.failures.organization_modules = { message: 'x', code: '57014' };
    await expect(resolvePortalContext()).rejects.toBeInstanceOf(ModulesUnavailableError);
    expect(state.updates).toEqual([]);
  });
});

describe('resolvePortalContext: what the mapping read asks for (the order cannot drift)', () => {
  it('asks for the signed-in account only, active customers only, the earliest acceptance first with nulls last, then the newest invite, then the customer id, at most PORTAL_MAPPINGS_TRIED_MAX', async () => {
    seed({ mappings: [mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z')] });
    await resolvePortalContext();
    const reads = state.calls.filter((c) => c.table === 'customer_users');
    const select = reads.find((c) => c.kind === 'select')!;
    expect(String(select.args[0])).toContain('customer:customers!inner(');
    expect(reads.filter((c) => c.kind === 'eq').map((c) => c.args)).toEqual([
      ['user_id', USER],
      ['customer.status', 'active'],
    ]);
    expect(reads.filter((c) => c.kind === 'order').map((c) => c.args)).toEqual([
      ['accepted_at', { ascending: true, nullsFirst: false }],
      ['invited_at', { ascending: false }],
      ['customer_id', { ascending: true }],
    ]);
    expect(PORTAL_MAPPINGS_TRIED_MAX).toBe(10);
    expect(reads.filter((c) => c.kind === 'limit').map((c) => c.args)).toEqual([[10]]);
  });

  it('reads the portal module and the organization once each, for all the workspaces tried together', async () => {
    seed({
      mappings: [
        mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_A2, '2026-10-02T00:00:00Z', '2026-09-01T00:00:00Z'),
        mapping(CUST_B1, '2026-11-01T00:00:00Z', '2026-10-30T00:00:00Z'),
      ],
    });
    await resolvePortalContext();
    for (const t of ['organization_modules', 'organizations']) {
      const reads = state.calls.filter((c) => c.table === t && c.kind === 'select');
      expect(reads).toHaveLength(1);
    }
    const ins = state.calls.filter((c) => c.kind === 'in');
    expect(ins.map((c) => [c.table, c.args[0], [...(c.args[1] as string[])].sort()])).toEqual(
      expect.arrayContaining([
        ['organization_modules', 'organization_id', [ORG_A, ORG_B]],
        ['organizations', 'id', [ORG_A, ORG_B]],
      ]),
    );
  });

  it('a single mapping makes the same three reads as before', async () => {
    seed({ mappings: [mapping(CUST_A1, '2026-10-01T00:00:00Z', '2026-09-01T00:00:00Z')] });
    await resolvePortalContext();
    expect(
      state.calls.filter((c) => c.kind === 'select').map((c) => c.table).sort(),
    ).toEqual(['customer_users', 'organization_modules', 'organizations']);
  });

  it('with more mappings than the bound, the earliest acceptance is inside the tried set', async () => {
    const extra = Array.from({ length: 12 }, (_, i) => ({
      id: `c${String(i).padStart(7, '0')}-0000-4000-8000-000000000000`,
    }));
    seed({
      mappings: [
        ...extra.map((c, i) =>
          mapping(c.id, `2026-11-${String(10 + i).padStart(2, '0')}T00:00:00Z`, '2026-11-01T00:00:00Z'),
        ),
        mapping(CUST_A1, '2026-01-01T00:00:00Z', '2026-12-01T00:00:00Z'),
      ],
      customers: [...extra.map((c) => customer(c.id, ORG_B)), customer(CUST_A1, ORG_A)],
    });
    expect(await resolvePortalContext()).toMatchObject({ customerId: CUST_A1 });
  });
});
