import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * TWO REAL DOWNLOAD ROUTES, THE REAL COMPARISON (no mocked context).
 *
 * A link the dashboard opens to an /api file names the organization the page
 * was drawn for in its address. withApiContext compares it with the
 * organization the request resolves to. The route tests mock the context, so
 * they cannot show that a route actually stops there. These two run the real
 * withApiContext (and the real apiReadContext, signedOutAnswer and the route
 * handler) over a fake database client: a report CSV (a buffered file) and
 * the orders PDF (a streamed one). A link from a page drawn for another
 * organization is answered with the sentence, as plain text, with no
 * Content-Disposition, before any service is built, any PDF is rendered or
 * the export budget is touched. Made-up ids.
 */

const refs = vi.hoisted(() => ({
  client: null as unknown,
  reportsService: vi.fn(),
  ordersService: vi.fn(),
  renderToStream: vi.fn(),
  exportRateLimited: vi.fn(),
}));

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
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: refs.exportRateLimited }));
vi.mock('@react-pdf/renderer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@react-pdf/renderer')>()),
  renderToStream: refs.renderToStream,
}));
vi.mock('@/server/services/reports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/reports')>()),
  ReportsService: refs.reportsService,
}));
vi.mock('@/server/services/order-requests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/order-requests')>()),
  OrderRequestsService: refs.ordersService,
}));

import { PAGE_ORGANIZATION_CHANGED_COPY, PAGE_ORGANIZATION_PARAM } from './header';
import { verifiedSessionAuth } from '@/test/verified-session-stub';

import { GET as ordersPdf } from '@/app/api/orders/export.pdf/route';
import { GET as reportCsv } from '@/app/api/reports/[slug]/csv/route';

const USER = '99999999-9999-4999-8999-999999999999';
const ORG_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const ORG_B = 'bbbbbbbb-2222-4222-8222-222222222222';

/** The account's active organization is B (switched there in another tab). */
const ACTIVE = ORG_B;

function table(single: unknown, list: unknown[] = []) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  for (const k of ['select', 'eq', 'is', 'not', 'in', 'limit', 'order']) q[k] = self;
  q.maybeSingle = async () => ({ data: single, error: null, status: 200 });
  q.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: list, error: null, status: 200 }).then(resolve);
  return q;
}

function organization(id: string) {
  return {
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
  };
}

function makeClient() {
  const memberships = [ORG_A, ORG_B];
  return {
    rpc: async () => ({
      error: null,
      data: {
        user_id: USER,
        profile: {
          id: USER,
          email: 'member@example.test',
          full_name: null,
          avatar_url: null,
          default_organization_id: ACTIVE,
          disabled_at: null,
        },
        memberships: memberships.map((organization_id) => ({
          organization_id,
          role: 'owner',
          organization: organization(organization_id),
          role_overrides: [],
          user_overrides: [],
          enabled_modules: [],
        })),
      },
    }),
    from: () => table(null, []),
    auth: {
      getUser: async () => ({ data: { user: { id: USER, factors: [] } }, error: null }),
      ...verifiedSessionAuth(() => ({ sub: USER, aal: 'aal1' })),
    },
  };
}

/** What the browser sends when a link is opened: a navigation, with the cookie. */
function link(path: string, page: string | undefined): Request {
  const url = new URL(`https://app.example.test${path}`);
  if (page !== undefined) url.searchParams.set(PAGE_ORGANIZATION_PARAM, page);
  return new Request(url, {
    headers: {
      cookie: 'sb-example-auth-token=abc',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    },
  });
}

const ROUTES = [
  {
    label: 'reports/[slug]/csv',
    path: '/api/reports/dead-stock/csv?days=30',
    call: (req: Request) =>
      reportCsv(req as never, { params: Promise.resolve({ slug: 'dead-stock' }) }),
  },
  {
    label: 'orders/export.pdf (streamed)',
    path: '/api/orders/export.pdf?status=all',
    call: (req: Request) => ordersPdf(req),
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  refs.client = makeClient();
  refs.exportRateLimited.mockResolvedValue(null);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe.each(ROUTES)(
  '$label, run for real, with a link from a page drawn for another organization',
  (route) => {
    it.each([
      ['another organization of the caller', ORG_A],
      ['an organization the caller does not belong to', 'cccccccc-3333-4333-8333-333333333333'],
    ])('%s: the sentence, as text, and nothing else ran', async (_label, page) => {
      const res = await route.call(link(route.path, page));

      expect(res.status).toBe(409);
      expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('content-disposition')).toBeNull();
      expect(await res.text()).toBe(PAGE_ORGANIZATION_CHANGED_COPY);

      expect(refs.reportsService).not.toHaveBeenCalled();
      expect(refs.ordersService).not.toHaveBeenCalled();
      expect(refs.renderToStream).not.toHaveBeenCalled();
      expect(refs.exportRateLimited).not.toHaveBeenCalled();
    });

    it('a link that names the active organization is not refused by the comparison', async () => {
      refs.reportsService.mockImplementation(() => {
        throw new Error('reached the service');
      });
      refs.ordersService.mockImplementation(() => {
        throw new Error('reached the service');
      });
      const res = await route.call(link(route.path, ACTIVE));
      // It went past the comparison (the stubbed services were reached).
      expect(res.status).not.toBe(409);
    });
  },
);
