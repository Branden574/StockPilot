import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The API's half of the page organization check
 * (lib/page-organization/header.ts).
 *
 * A dashboard page names the organization it was drawn for on its calls to
 * the app's own /api routes. withApiContext compares that with the
 * organization it resolved from the caller's own membership; when they
 * differ it gives no context and marks the request, and the route's
 * signed-out answer (server/lib/api-signed-out.ts) turns the mark into one
 * 409 with the fixed sentence. A request that names no page organization
 * (the phone, anything that is not a dashboard page) is answered exactly as
 * before, and the header never chooses the organization. Made-up ids.
 */

const refs = vi.hoisted(() => ({ client: null as unknown }));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key',
  },
}));
vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@supabase/supabase-js')>()),
  createClient: () => refs.client,
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => refs.client }));

import {
  PAGE_ORGANIZATION_CHANGED_COPY,
  PAGE_ORGANIZATION_HEADER,
  PAGE_ORGANIZATION_PARAM,
  PAGE_ORGANIZATION_REFUSED_LOG,
} from '@/lib/page-organization/header';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { verifiedSessionAuth } from '@/test/verified-session-stub';

import { withApiContext } from './api-context';
import { apiRefusalOf } from './api-refusal';

const USER = '99999999-9999-4999-8999-999999999999';
const ORG_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const ORG_B = 'bbbbbbbb-2222-4222-8222-222222222222';
/** An organization the caller has no membership in. */
const ORG_ELSEWHERE = 'cccccccc-3333-4333-8333-333333333333';

const world = {
  /** The account's active organization: switched to B somewhere else. */
  defaultOrganization: ORG_B as string | null,
  /** 'answer': the one round trip; 'off': the separate reads. */
  rpc: 'answer' as 'answer' | 'off',
  /** Every table the client was asked for. */
  tables: [] as string[],
};

function table(single: unknown, list: unknown[] = []) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  for (const k of ['select', 'eq', 'is', 'not', 'in', 'limit', 'order']) q[k] = self;
  q.maybeSingle = async () => ({ data: single, error: null, status: 200 });
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: list, error: null, status: 200 }).then(resolve);
  return q;
}

const organization = (id: string) => ({
  id,
  name: 'Made-up organization',
  logo_url: null,
  terminology: null,
  mfa_policy: 'optional',
  timezone: null,
  nav_overrides: null,
  dashboard_layout: null,
  order_status_config: null,
  all_modules_comp: false,
  order_catalog_last_hide_at: null,
});

function makeClient() {
  const memberships = [ORG_A, ORG_B];
  return {
    rpc: async () =>
      world.rpc === 'off'
        ? { data: null, error: { code: 'PGRST202', message: 'not found' } }
        : {
            error: null,
            data: {
              user_id: USER,
              profile: {
                id: USER,
                email: 'member@example.test',
                full_name: null,
                avatar_url: null,
                default_organization_id: world.defaultOrganization,
                disabled_at: null,
              },
              memberships: memberships.map((organization_id) => ({
                organization_id,
                role: 'staff',
                organization: organization(organization_id),
                role_overrides: [],
                user_overrides: [],
                enabled_modules: [],
              })),
            },
          },
    from: (name: string) => {
      world.tables.push(name);
      if (name === 'user_profiles') {
        const row = {
          id: USER,
          default_organization_id: world.defaultOrganization,
          disabled_at: null,
        };
        return table(row, [row]);
      }
      if (name === 'organization_members') {
        let named: string | null = null;
        const q = table(null, []);
        q.eq = (column: string, value: string) => {
          if (column === 'organization_id') named = value;
          return q;
        };
        q.then = (resolve: (v: unknown) => unknown) => {
          const id = named === null ? memberships[0] : memberships.find((m) => m === named);
          return Promise.resolve({
            data: id ? [{ organization_id: id, role: 'staff' }] : [],
            error: null,
            status: 200,
          }).then(resolve);
        };
        return q;
      }
      if (name === 'organizations')
        return table({ mfa_policy: 'optional', all_modules_comp: false });
      return table(null, []);
    },
    auth: {
      getUser: async () => ({ data: { user: { id: USER, factors: [] } }, error: null }),
      ...verifiedSessionAuth(() => ({ sub: USER, aal: 'aal1' })),
    },
  };
}

const URL_ = 'https://app.example.test/api/v1/locations';

/** A dashboard page's call: the session cookie, and what the page says it was drawn for. */
function fromPage(page: string | undefined, init: { method?: string } = {}): Request {
  const method = init.method ?? 'GET';
  return new Request(URL_, {
    method,
    headers: {
      cookie: 'sb-example-auth-token=abc',
      ...(method === 'GET'
        ? {}
        : { origin: 'https://app.example.test', 'sec-fetch-site': 'same-origin' }),
      ...(page === undefined ? {} : { [PAGE_ORGANIZATION_HEADER]: page }),
    },
  });
}

/** The phone's call: a bearer token and the organization it works in. */
function fromPhone(organizationId: string, extra: Record<string, string> = {}): Request {
  const payload = { sub: USER, aal: 'aal1', exp: Math.floor(Date.now() / 1000) + 3600 };
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const phoneCall = `${encode({ alg: 'HS256' })}.${encode(payload)}.${encode({ made: 'up' })}`;
  return new Request(URL_, {
    headers: {
      authorization: `Bearer ${phoneCall}`,
      'x-organization-id': organizationId,
      ...extra,
    },
  });
}

async function answerOf(req: Request) {
  const res = signedOutAnswer(req, { error: 'unauthorized' });
  return {
    status: res.status,
    body: await res.json(),
    cacheControl: res.headers.get('cache-control'),
  };
}

const REFUSED_409 = {
  status: 409,
  body: {
    error: 'conflict',
    message: PAGE_ORGANIZATION_CHANGED_COPY,
    details: { reason: 'organization_changed' },
  },
  cacheControl: 'private, no-store',
};

beforeEach(() => {
  world.defaultOrganization = ORG_B;
  world.rpc = 'answer';
  world.tables = [];
  refs.client = makeClient();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe.each(['answer', 'off'] as const)(
  'a dashboard page calls /api (context read: %s)',
  (rpc) => {
    beforeEach(() => {
      world.rpc = rpc;
    });

    it('match: the page was drawn for the active organization, and gets its context', async () => {
      const req = fromPage(ORG_B);
      const ctx = await withApiContext(req);
      expect(ctx?.organizationId).toBe(ORG_B);
      expect(apiRefusalOf(req)).toBeNull();
    });

    it('absent: a call that names no page organization is answered exactly as before', async () => {
      const req = fromPage(undefined);
      const ctx = await withApiContext(req);
      expect(ctx?.organizationId).toBe(ORG_B);
      expect(apiRefusalOf(req)).toBeNull();
      expect(await answerOf(req)).toEqual({
        status: 401,
        body: { error: 'unauthorized' },
        cacheControl: null,
      });
    });

    it.each([
      ['another organization of the caller', ORG_A],
      ['an organization the caller does not belong to', ORG_ELSEWHERE],
      ['a value that is not an id', 'not-an-id'],
    ])('mismatch (%s): no context, and the route answers one 409', async (_label, page) => {
      const req = fromPage(page);
      expect(await withApiContext(req)).toBeNull();
      expect(apiRefusalOf(req)).toBe('organization_changed');
      expect(await answerOf(req)).toEqual(REFUSED_409);
      // The answer names no organization.
      const text = JSON.stringify((await answerOf(req)).body);
      expect(text).not.toContain(page);
      expect(text).not.toContain(ORG_B);
    });

    it('a write from a page drawn for another organization gets no context either', async () => {
      const req = fromPage(ORG_A, { method: 'POST' });
      expect(await withApiContext(req)).toBeNull();
      expect(await answerOf(req)).toEqual(REFUSED_409);
    });

    it('the header never chooses the organization: no context is ever built for the one it names', async () => {
      for (const page of [ORG_A, ORG_B, ORG_ELSEWHERE, undefined]) {
        const ctx = await withApiContext(fromPage(page));
        if (ctx) expect(ctx.organizationId).toBe(ORG_B);
      }
    });

    it('a later call on the same request starts clean', async () => {
      const req = fromPage(ORG_A);
      expect(await withApiContext(req)).toBeNull();
      world.defaultOrganization = ORG_A;
      refs.client = makeClient();
      expect((await withApiContext(req))?.organizationId).toBe(ORG_A);
      expect(apiRefusalOf(req)).toBeNull();
    });
  },
);

describe('the phone app', () => {
  it('names its organization in X-Organization-Id and no page organization: unaffected', async () => {
    for (const organizationId of [ORG_A, ORG_B]) {
      const req = fromPhone(organizationId);
      const ctx = await withApiContext(req);
      expect(ctx?.organizationId).toBe(organizationId);
      expect(apiRefusalOf(req)).toBeNull();
    }
  });

  it('a bearer call that does name a page organization is held to the same comparison, nothing wider', async () => {
    const same = fromPhone(ORG_A, { [PAGE_ORGANIZATION_HEADER]: ORG_A });
    expect((await withApiContext(same))?.organizationId).toBe(ORG_A);
    const other = fromPhone(ORG_A, { [PAGE_ORGANIZATION_HEADER]: ORG_B });
    expect(await withApiContext(other)).toBeNull();
    expect(await answerOf(other)).toEqual(REFUSED_409);
  });
});

describe('signedOutAnswer for the mark', () => {
  it('answers the 409 whatever body the route would have sent, text included', async () => {
    const req = fromPage(ORG_A);
    await withApiContext(req);
    const res = signedOutAnswer(req, 'Unauthorized', { 'Content-Type': 'text/plain' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(REFUSED_409.body);
  });
});

/**
 * A link or a window the page opens to an /api route (a report file, an
 * export, a print page). The browser loads it itself, so it carries no header:
 * the page writes the organization it was drawn for into the address
 * (lib/page-organization/client.ts), and the same comparison holds.
 */
const FILE_URL = 'https://app.example.test/api/reports/dead-stock/csv?days=30';

function linkFromPage(
  page: string | undefined,
  extra: Record<string, string> = {},
  base = FILE_URL,
): Request {
  const url = new URL(base);
  if (page !== undefined) url.searchParams.set(PAGE_ORGANIZATION_PARAM, page);
  return new Request(url, {
    headers: {
      cookie: 'sb-example-auth-token=abc',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      ...extra,
    },
  });
}

describe('a link the page opens to an /api file', () => {
  it('match: the link names the active organization, and gets its context', async () => {
    const req = linkFromPage(ORG_B);
    expect((await withApiContext(req))?.organizationId).toBe(ORG_B);
    expect(apiRefusalOf(req)).toBeNull();
  });

  it('absent or empty: a link that names no page organization is answered exactly as before', async () => {
    for (const page of [undefined, '', '   ']) {
      const req = linkFromPage(page);
      expect((await withApiContext(req))?.organizationId).toBe(ORG_B);
      expect(apiRefusalOf(req)).toBeNull();
    }
  });

  it.each([
    ['another organization of the caller', ORG_A],
    ['an organization the caller does not belong to', ORG_ELSEWHERE],
    ['a value that is not an id', 'not-an-id'],
  ])('mismatch (%s): no context, and no table is read', async (_label, page) => {
    const req = linkFromPage(page);
    world.tables = [];
    expect(await withApiContext(req)).toBeNull();
    expect(apiRefusalOf(req)).toBe('organization_changed');
    // The one context round trip reads no table.
    expect(world.tables).toEqual([]);
  });

  it.each([
    ['the active one first, another second', [ORG_B, ORG_A]],
    ['another first, the active one second', [ORG_A, ORG_B]],
  ])(
    'repeated (%s): any value naming another organization refuses, as two header values would',
    async (_label, named) => {
      const url = new URL(FILE_URL);
      for (const value of named) url.searchParams.append(PAGE_ORGANIZATION_PARAM, value);
      const req = new Request(url, {
        headers: { cookie: 'sb-example-auth-token=abc', 'sec-fetch-mode': 'navigate' },
      });
      expect(await withApiContext(req)).toBeNull();
      expect(apiRefusalOf(req)).toBe('organization_changed');
    },
  );

  it('repeated, every value naming the active organization: served', async () => {
    const url = new URL(FILE_URL);
    for (const value of [ORG_B, ` ${ORG_B.toUpperCase()} `]) {
      url.searchParams.append(PAGE_ORGANIZATION_PARAM, value);
    }
    const req = new Request(url, { headers: { cookie: 'sb-example-auth-token=abc' } });
    expect((await withApiContext(req))?.organizationId).toBe(ORG_B);
  });

  it('opened in the browser, the refusal is the sentence itself, as plain text, never stored', async () => {
    const req = linkFromPage(ORG_A);
    await withApiContext(req);
    const res = signedOutAnswer(req, { error: 'unauthenticated' });
    expect(res.status).toBe(409);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('content-disposition')).toBeNull();
    const text = await res.text();
    expect(text).toBe(PAGE_ORGANIZATION_CHANGED_COPY);
    expect(text).not.toContain(ORG_A);
    expect(text).not.toContain(ORG_B);
  });

  it('fetched by the page (a download it saves itself), the refusal stays the 409 body the page reads', async () => {
    const req = linkFromPage(ORG_A, { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' });
    await withApiContext(req);
    expect(await answerOf(req)).toEqual(REFUSED_409);
  });

  it('a link and a header that disagree are refused: either one naming another organization is enough', async () => {
    const headerOther = linkFromPage(ORG_B, { [PAGE_ORGANIZATION_HEADER]: ORG_A });
    expect(await withApiContext(headerOther)).toBeNull();
    const linkOther = linkFromPage(ORG_A, { [PAGE_ORGANIZATION_HEADER]: ORG_B });
    expect(await withApiContext(linkOther)).toBeNull();
    const both = linkFromPage(ORG_B, { [PAGE_ORGANIZATION_HEADER]: ORG_B });
    expect((await withApiContext(both))?.organizationId).toBe(ORG_B);
  });

  it('the parameter never chooses the organization', async () => {
    for (const page of [ORG_A, ORG_B, ORG_ELSEWHERE, undefined]) {
      const ctx = await withApiContext(linkFromPage(page));
      if (ctx) expect(ctx.organizationId).toBe(ORG_B);
    }
  });

  it('the phone is unaffected: it sends no parameter', async () => {
    const req = fromPhone(ORG_A);
    expect((await withApiContext(req))?.organizationId).toBe(ORG_A);
  });

  it('logs the one refusal line, with the method and the path and never the address with its query', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const req = linkFromPage(ORG_A);
    await withApiContext(req);
    expect(info).toHaveBeenCalledWith(PAGE_ORGANIZATION_REFUSED_LOG, {
      method: 'GET',
      path: '/api/reports/dead-stock/csv',
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain(ORG_A);
  });
});

describe('the refusal line', () => {
  it('an /api call writes the same line as an action, so counting it counts every refusal', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await withApiContext(fromPage(ORG_A));
    expect(PAGE_ORGANIZATION_REFUSED_LOG.startsWith('[page-organization] refused')).toBe(true);
    expect(info).toHaveBeenCalledWith(PAGE_ORGANIZATION_REFUSED_LOG, {
      method: 'GET',
      path: '/api/v1/locations',
    });
  });
});
