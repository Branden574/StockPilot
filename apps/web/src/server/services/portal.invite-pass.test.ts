import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Security invariant (docket S84): the portal opens the workspace whose
 * invitation the person pressed. An acceptance is stored only through that
 * mapping's own pass (never by a visit), only for an account that has no
 * accepted mapping at an active customer, and behind the gates the resolver
 * already has (authenticator code, module, plan). A person's only mapping
 * opens for the visit and is not stored.
 *
 * The service-role client is a stand-in that records every acceptance write.
 * Made-up people and workspaces only.
 */

const SIGNING_INPUT = vi.hoisted(() => 'test-only-signing-input');

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER_USER = '99999999-2222-4333-8444-555555555555';
const ORG_B = 'bbbbbbbb-1111-4111-8111-111111111111';
const ORG_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const CUST_B = '77777777-7777-4777-8777-777777777777';
const CUST_A = '66666666-6666-4666-8666-666666666666';
const CUST_C = '55555555-5555-4555-8555-555555555555';

type Mapping = { customer: string; org: string; accepted: string | null; invited: string; status?: string };

const state = vi.hoisted(() => ({
  mappings: [] as unknown[],
  portalOffOrgs: new Set<string>(),
  stepUp: false,
  writes: [] as Array<{ customer: string; user: string; guardAcceptedNull: boolean }>,
  reads: [] as string[],
}));

vi.mock('server-only', () => ({}));
const jar = vi.hoisted(() => ({ pass: null as string | null }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'sp_portal_invite' && jar.pass ? { value: jar.pass } : undefined),
  }),
}));
vi.mock('@/lib/env', () => ({
  env: { SUPABASE_SERVICE_ROLE_KEY: SIGNING_INPUT },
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
vi.mock('@/lib/auth/step-up-gate', () => ({ stepUpIsOwedByUser: async () => state.stepUp }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));
vi.mock('@/server/services/returns-requester', () => ({
  trackingRowsForOrders: vi.fn(async () => new Map()),
}));

const ORG_ROW = { name: 'Example Supplier', logo_url: null, plan: null, access_tier: 'business' };

function table(name: string) {
  const filters: Record<string, unknown> = {};
  let isWrite = false;
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.order = () => q;
  q.limit = () => q;
  q.in = (col: string, v: unknown) => {
    filters[`in:${col}`] = v;
    return q;
  };
  q.eq = (col: string, v: unknown) => {
    filters[col] = v;
    return q;
  };
  q.is = (col: string, v: unknown) => {
    filters[`is:${col}`] = v;
    return q;
  };
  q.update = () => {
    isWrite = true;
    return q;
  };
  const result = (): { data: unknown; error: null} => {
    if (name === 'customer_users') {
      if (isWrite) {
        state.writes.push({
          customer: String(filters.customer_id),
          user: String(filters.user_id),
          guardAcceptedNull: filters['is:accepted_at'] === null,
        });
        return { data: null, error: null };
      }
      return { data: state.mappings, error: null };
    }
    if (name === 'organization_modules') {
      const orgs = filters['in:organization_id'] as string[] | undefined;
      if (orgs) {
        return {
          data: orgs.filter((o) => !state.portalOffOrgs.has(o)).map((o) => ({ organization_id: o })),
          error: null,
        };
      }
      return { data: null, error: null };
    }
    if (name === 'organizations') {
      const orgs = filters['in:id'] as string[] | undefined;
      if (orgs) return { data: orgs.map((id) => ({ id, ...ORG_ROW })), error: null };
      return { data: ORG_ROW, error: null };
    }
    return { data: [], error: null };
  };
  q.maybeSingle = async () => {
    state.reads.push(name);
    if (name === 'organization_modules') {
      const org = filters.organization_id as string;
      return {
        data: state.portalOffOrgs.has(org) ? null : { module_id: 'b2b_portal', settings: null },
        error: null,
      };
    }
    return result();
  };
  q.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve);
  return q;
}

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ from: (n: string) => table(n) }) }));

import { mintPortalInvitePass } from '@/lib/auth/portal-invite-pass';

import { PORTAL_CODE_PAGE, resolvePortalContext } from './portal';

function row(m: Mapping) {
  return {
    customer_id: m.customer,
    email: 'buyer@example.test',
    accepted_at: m.accepted,
    invited_at: m.invited,
    customer: {
      id: m.customer,
      name: `Customer ${m.customer.slice(0, 2)}`,
      status: m.status ?? 'active',
      organization_id: m.org,
      price_list_id: null,
    },
  };
}
const set = (...ms: Mapping[]) => {
  state.mappings = ms.map(row);
};
const passFor = (customer: string, user = USER, now = new Date()) =>
  mintPortalInvitePass({ userId: user, customerId: customer, now })!;
const PENDING_B: Mapping = { customer: CUST_B, org: ORG_B, accepted: null, invited: '2026-09-01T00:00:00Z' };
const PENDING_A: Mapping = { customer: CUST_A, org: ORG_A, accepted: null, invited: '2026-10-01T00:00:00Z' };
const ACCEPTED_B: Mapping = { ...PENDING_B, accepted: '2026-09-02T00:00:00Z' };

async function resolve(invitePass?: string | null) {
  jar.pass = invitePass ?? null;
  const heard: string[] = [];
  const ctx = await resolvePortalContext({ readInvitePass: true, report: (o) => heard.push(o) });
  return { ctx, heard };
}

beforeEach(() => {
  state.mappings = [];
  state.portalOffOrgs = new Set();
  state.stepUp = false;
  state.writes = [];
  state.reads = [];
});

describe('resolvePortalContext and the invitation pressed (S84)', () => {
  it('with two invitations and no pass, nothing opens and nothing is stored', async () => {
    set(PENDING_B, PENDING_A);
    const { ctx, heard } = await resolve();
    expect(ctx).toBeNull();
    expect(heard).toEqual(['invite_needed']);
    expect(state.writes).toEqual([]);
  });

  it('with two invitations, the pass of the older one opens it and stores only it', async () => {
    set(PENDING_B, PENDING_A);
    const { ctx } = await resolve(passFor(CUST_B));
    expect(ctx?.customerId).toBe(CUST_B);
    expect(ctx?.organizationId).toBe(ORG_B);
    expect(state.writes).toEqual([{ customer: CUST_B, user: USER, guardAcceptedNull: true }]);
  });

  it('the newest invitation does not win by being newest: the pass of either opens its own', async () => {
    set(PENDING_B, PENDING_A);
    expect((await resolve(passFor(CUST_A))).ctx?.customerId).toBe(CUST_A);
    expect(state.writes.map((w) => w.customer)).toEqual([CUST_A]);
  });

  it('a sole pending mapping opens with no pass and is not stored', async () => {
    set(PENDING_A);
    const { ctx, heard } = await resolve();
    expect(ctx?.customerId).toBe(CUST_A);
    expect(heard).toEqual([]);
    expect(state.writes).toEqual([]);
  });

  it('a sole pending mapping with its own pass is stored', async () => {
    set(PENDING_A);
    expect((await resolve(passFor(CUST_A))).ctx?.customerId).toBe(CUST_A);
    expect(state.writes).toHaveLength(1);
  });

  it('an invitation beside a row at an archived customer is not opened without its pass', async () => {
    set(PENDING_A, { ...PENDING_B, status: 'archived' });
    const { ctx, heard } = await resolve();
    expect(ctx).toBeNull();
    expect(heard).toEqual(['invite_needed']);
    expect(state.writes).toEqual([]);
    expect((await resolve(passFor(CUST_A))).ctx?.customerId).toBe(CUST_A);
  });

  it('among accepted mappings the earliest acceptance opens, whatever order they are read in, and a pass stores nothing', async () => {
    const LATE: Mapping = { customer: CUST_A, org: ORG_A, accepted: '2026-11-01T00:00:00Z', invited: '2026-10-30T00:00:00Z' };
    const EARLY: Mapping = { customer: CUST_B, org: ORG_B, accepted: '2026-10-01T00:00:00Z', invited: '2026-09-01T00:00:00Z' };
    const PENDING_C: Mapping = { customer: CUST_C, org: ORG_A, accepted: null, invited: '2026-12-01T00:00:00Z' };
    set(PENDING_C, LATE, EARLY);
    const { ctx, heard } = await resolve(passFor(CUST_C));
    expect(ctx?.customerId).toBe(CUST_B);
    expect(heard).toEqual(['pressed_not_opened']);
    expect(state.writes).toEqual([]);
  });

  it('an accepted mapping whose portal is off is passed over for the next accepted one; a pending invitation is never the next one', async () => {
    const EARLY: Mapping = { customer: CUST_B, org: ORG_B, accepted: '2026-10-01T00:00:00Z', invited: '2026-09-01T00:00:00Z' };
    const LATER: Mapping = { customer: CUST_A, org: ORG_A, accepted: '2026-11-01T00:00:00Z', invited: '2026-10-30T00:00:00Z' };
    const PENDING_C: Mapping = { customer: CUST_C, org: ORG_A, accepted: null, invited: '2026-12-01T00:00:00Z' };
    set(EARLY, LATER, PENDING_C);
    state.portalOffOrgs = new Set([ORG_B]);
    expect((await resolve()).ctx?.customerId).toBe(CUST_A);
    state.portalOffOrgs = new Set([ORG_A, ORG_B]);
    expect((await resolve()).ctx).toBeNull();
    expect(state.writes).toEqual([]);
  });

  it('an accepted mapping stays open when a second invitation\'s pass arrives, and nothing is stored', async () => {
    set(ACCEPTED_B, PENDING_A);
    const { ctx, heard } = await resolve(passFor(CUST_A));
    expect(ctx?.customerId).toBe(CUST_B);
    expect(heard).toEqual(['pressed_not_opened']);
    expect(state.writes).toEqual([]);
  });

  it('an accepted mapping opens with no word when there is no pass, or the pass is for itself', async () => {
    set(ACCEPTED_B, PENDING_A);
    expect((await resolve()).heard).toEqual([]);
    expect((await resolve(passFor(CUST_B))).heard).toEqual([]);
    expect(state.writes).toEqual([]);
  });

  it('a pass does not store a mapping whose organization has the portal off', async () => {
    set(PENDING_B, PENDING_A);
    state.portalOffOrgs.add(ORG_B);
    const { ctx } = await resolve(passFor(CUST_B));
    expect(ctx).toBeNull();
    expect(state.writes).toEqual([]);
  });

  it('with the portal off everywhere, waiting invitations make the person not a portal user (no card)', async () => {
    set(PENDING_B, PENDING_A);
    state.portalOffOrgs.add(ORG_B).add(ORG_A);
    const { ctx, heard } = await resolve();
    expect(ctx).toBeNull();
    expect(heard).toEqual([]);
  });

  describe('a pass that is ignored (the visit goes on as with no pass)', () => {
    it.each([
      ['stale', () => passFor(CUST_B, USER, new Date(Date.now() - 901_000))],
      ['for another account', () => passFor(CUST_B, OTHER_USER)],
      ['for a customer the account has no row at', () => passFor(CUST_C)],
      ['edited by one character', () => passFor(CUST_B).replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))],
      ['not a pass at all', () => 'v2.not.a.pass'],
    ])('%s', async (_label, make) => {
      set(PENDING_B, PENDING_A);
      const { ctx, heard } = await resolve(make());
      expect(ctx).toBeNull();
      expect(heard).toEqual(['invite_needed']);
      expect(state.writes).toEqual([]);
    });
  });

  it('a pass is never stored before the authenticator code: the code page comes first and nothing is read or stored', async () => {
    set(PENDING_B, PENDING_A);
    state.stepUp = true;
    await expect(resolve(passFor(CUST_B))).rejects.toThrow(`REDIRECT:${PORTAL_CODE_PAGE}`);
    expect(state.writes).toEqual([]);
  });

  it('the portal\'s actions never read the cookie: a pass that is there is not used', async () => {
    set(PENDING_B, PENDING_A);
    jar.pass = passFor(CUST_B);
    expect(await resolvePortalContext()).toBeNull();
    expect(state.writes).toEqual([]);
  });

  it('a pass stores once: a second visit with the same pass changes nothing more', async () => {
    set({ ...PENDING_B, accepted: '2026-12-01T00:00:00Z' }, PENDING_A);
    await resolve(passFor(CUST_B));
    expect(state.writes).toEqual([]);
  });
});
