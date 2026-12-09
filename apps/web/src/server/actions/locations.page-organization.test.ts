import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A CREATE THAT CARRIES NOTHING FROM THE PAGE is refused when the page was
 * drawn for another organization.
 *
 * "New location" sends a name and a type: no id that belongs to the
 * organization on screen. The account's organization is one value shared by
 * every tab, so when it was switched somewhere else, the row was built from
 * the organization active at that moment and nothing contradicted it: it was
 * created in the organization the page was not showing.
 *
 * Everything from the action down is the real code (the action, the service,
 * withContext, session.ts and its check); only the network is faked, and it
 * records every table it is asked for. Made-up organizations and names.
 */

vi.mock('next/navigation', async (importOriginal) => ({
  // The rest is Next's own: the actions' catches ask it what is control flow.
  ...(await importOriginal<typeof import('next/navigation')>()),
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock('@/server/loaders/inventory-list', () => ({
  revalidateInventoryListForCurrentOrg: vi.fn(async () => {}),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const PAGE_HEADER = 'x-stockpilot-page-organization';

/** The request as the server sees it. `page` is what the page says it was drawn for. */
const request = vi.hoisted(() => ({ page: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    const h = new Headers({
      'x-stockpilot-user-id': '33333333-3333-4333-8333-333333333333',
      'x-stockpilot-user-email': 'member@example.test',
      'x-pathname': '/dashboard/locations',
      'next-action': 'made-up-action-id',
    });
    if (request.page !== undefined) h.set('x-stockpilot-page-organization', request.page);
    return h;
  }),
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: () => {} })),
}));

/** What the fake database was asked for. */
const calls = {
  tables: [] as string[],
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  rpcs: [] as string[],
};

const orgRow = (id: string, name: string) => ({
  id,
  name,
  logo_url: null,
  terminology: null,
  mfa_policy: 'optional' as const,
  timezone: 'UTC',
  nav_overrides: null,
  dashboard_layout: null,
  order_status_config: null,
  all_modules_comp: false,
  order_catalog_last_hide_at: null,
});

/** A table that accepts anything and answers one made-up row. */
function table(name: string) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  for (const k of [
    'select',
    'eq',
    'neq',
    'is',
    'not',
    'in',
    'or',
    'ilike',
    'limit',
    'order',
    'range',
    'update',
    'delete',
    'upsert',
    'match',
    'filter',
    'gte',
    'lte',
    'gt',
    'lt',
  ]) {
    q[k] = self;
  }
  q.insert = (row: Record<string, unknown>) => {
    calls.inserts.push({ table: name, row });
    return q;
  };
  const one = {
    id: '44444444-4444-4444-8444-444444444444',
    name: 'Made-up Annex',
    plan: 'enterprise',
  };
  q.single = async () => ({ data: one, error: null });
  q.maybeSingle = async () => ({ data: one, error: null });
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null, count: 0 }).then(resolve);
  return q;
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    rpc: async (fn: string) => {
      calls.rpcs.push(fn);
      if (fn !== 'get_request_context') return { data: null, error: null };
      return {
        error: null,
        data: {
          user_id: USER,
          profile: {
            id: USER,
            email: 'member@example.test',
            full_name: 'Made-up Member',
            avatar_url: null,
            // The organization active NOW: switched to B in another tab.
            default_organization_id: ORG_B,
            disabled_at: null,
          },
          memberships: [
            { organization_id: ORG_A, name: 'Made-up Academy' },
            { organization_id: ORG_B, name: 'Made-up Depot' },
          ].map((m) => ({
            organization_id: m.organization_id,
            role: 'owner',
            organization: orgRow(m.organization_id, m.name),
            role_overrides: [],
            user_overrides: [],
            enabled_modules: [],
          })),
        },
      };
    },
    from: (name: string) => {
      calls.tables.push(name);
      return table(name);
    },
    auth: {
      getClaims: async () => ({ data: { claims: { sub: USER, aal: 'aal1' } }, error: null }),
      getSession: async () => ({
        data: { session: { access_token: 'stored.token' } },
        error: null,
      }),
      getUser: async () => ({ data: { user: { id: USER, factors: [] } }, error: null }),
    },
  }),
}));

import { ServiceError } from '@/server/services/context';
import { requireOrgContext } from '@/lib/auth/session';

import { createLocationAction } from './locations';

/** True for the one refusal: a `conflict` ServiceError whose reason is organization_changed. */
function isPageOrganizationChanged(e: unknown): e is ServiceError {
  return (
    e instanceof ServiceError &&
    e.code === 'conflict' &&
    e.details?.reason === 'organization_changed'
  );
}

const NEW_LOCATION = { name: 'Made-up Annex', type: 'room' } as never;

beforeEach(() => {
  request.page = undefined;
  calls.tables = [];
  calls.inserts = [];
  calls.rpcs = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the page header is the fixture this file thinks it is', () => {
  it('matches the name the browser module sends', async () => {
    const { PAGE_ORGANIZATION_HEADER } = await import('@/lib/page-organization/header');
    expect(PAGE_HEADER).toBe(PAGE_ORGANIZATION_HEADER);
  });
});

describe('New location from a page drawn for organization A, while the account is in B', () => {
  it('is refused with the one sentence, and nothing is read or written', async () => {
    request.page = ORG_A;
    const res = await createLocationAction(NEW_LOCATION);
    expect(res).toEqual({
      ok: false,
      error: {
        code: 'conflict',
        message:
          'You switched to another organization in another tab or window, so nothing was changed. Switch back, or reload the page.',
        details: { reason: 'organization_changed' },
      },
    });
    // Nothing but the caller's own context was read: no table at all.
    expect(calls.tables).toEqual([]);
    expect(calls.inserts).toEqual([]);
    expect(calls.rpcs.every((fn) => fn === 'get_request_context')).toBe(true);
  });

  it('the context itself is refused, for every action that asks for it', async () => {
    request.page = ORG_A;
    const thrown = await requireOrgContext().then(
      () => null,
      (e: unknown) => e,
    );
    expect(isPageOrganizationChanged(thrown)).toBe(true);
  });

  it('a header that is not an organization id is refused the same way', async () => {
    request.page = 'not-an-id';
    const res = await createLocationAction(NEW_LOCATION);
    expect(res.ok).toBe(false);
    expect(calls.inserts).toEqual([]);
  });

  it('an organization the member does not belong to is refused the same way, and is never used', async () => {
    request.page = '99999999-9999-4999-8999-999999999999';
    const res = await createLocationAction(NEW_LOCATION);
    expect(res).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(calls.inserts).toEqual([]);
    expect(JSON.stringify(res)).not.toContain('99999999');
  });
});

describe('the header never chooses the organization', () => {
  it('a page drawn for B (the active organization) creates the location in B', async () => {
    request.page = ORG_B;
    const res = await createLocationAction(NEW_LOCATION);
    expect(res.ok).toBe(true);
    const created = calls.inserts.filter((i) => i.table === 'locations');
    expect(created).toHaveLength(1);
    expect(created[0]!.row.organization_id).toBe(ORG_B);
  });

  it('a request with no header is answered exactly as before: for the active organization', async () => {
    const res = await createLocationAction(NEW_LOCATION);
    expect(res.ok).toBe(true);
    const created = calls.inserts.filter((i) => i.table === 'locations');
    expect(created).toHaveLength(1);
    expect(created[0]!.row.organization_id).toBe(ORG_B);
    const ctx = await requireOrgContext();
    expect(ctx.organizationId).toBe(ORG_B);
  });

  it('no row is ever written for the organization the header names', async () => {
    for (const page of [ORG_A, ORG_B, undefined]) {
      request.page = page;
      await createLocationAction(NEW_LOCATION);
    }
    expect(calls.inserts.some((i) => i.row.organization_id === ORG_A)).toBe(false);
  });
});
