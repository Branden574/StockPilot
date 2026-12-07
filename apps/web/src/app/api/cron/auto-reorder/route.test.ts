import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportError } from '@/lib/error-reporter';
import { NOT_A_LIST } from '@/test/postgrest-answers';
import {
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
  type QueryResult,
} from '@/test/supabase-mock';

/**
 * The daily automatic-reordering cron's notice to the organization's owners
 * and admins (B105). It counted the purchase orders the run marked as
 * ordered as "sent" ("Auto-reorder created 3 purchase orders, 1 sent."), but
 * what the run does in that mode is the status change Mark as ordered makes
 * (runAutoReorder's updateStatus 'ordered'): nothing is sent to a supplier,
 * so the supplier never hears of an order the notice called sent.
 */

vi.mock('@/lib/env', () => ({ env: { CRON_SECRET: 'test-cron-secret' } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

const adminHolder = { client: null as unknown };
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn(() => adminHolder.client) }));

const createNotification = vi.fn(async (_args: unknown) => 'notif-id');
vi.mock('@/server/services/notifications', () => ({
  createNotification: (args: unknown) => createNotification(args),
}));

type RunSummary = {
  created: number;
  sent: number;
  heldForReview: number;
  skippedDuplicate: number;
  skippedNoSupplier: number;
  supplierFailures: number;
  sendFailed: number;
  createFailed: number;
};
const summaryHolder = { summary: null as RunSummary | null };
vi.mock('@/server/services/purchase-orders', () => ({
  PurchaseOrdersService: class {
    async runAutoReorder() {
      return summaryHolder.summary;
    }
  },
}));

vi.mock('@stockpilot/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stockpilot/core')>();
  return { ...actual, planAllowsAutoReorder: () => true };
});

import { GET } from './route';

const NONE: RunSummary = {
  created: 0,
  sent: 0,
  heldForReview: 0,
  skippedDuplicate: 0,
  skippedNoSupplier: 0,
  supplierFailures: 0,
  sendFailed: 0,
  createFailed: 0,
};

function run(summary: RunSummary) {
  summaryHolder.summary = summary;
  adminHolder.client = makeSupabaseStub({
    // The settings read (one organization that turned automatic reordering
    // on, in the mode that marks purchase orders as ordered), then the
    // organization's enabled modules.
    'organization_modules.select': (call: MockCall) =>
      call.args[0]?.[0] === 'organization_id, settings'
        ? {
            data: [
              {
                organization_id: 'org-1',
                settings: { autoReorder: { enabled: true, mode: 'send', maxAutoSendCents: null } },
              },
            ],
            error: null,
          }
        : { data: [{ module_id: 'purchase_orders' }], error: null },
    // The organization's settings read again as its turn starts.
    'organization_modules.select.maybeSingle': {
      data: { settings: { autoReorder: { enabled: true, mode: 'send', maxAutoSendCents: null } } },
      error: null,
    },
    'organizations.select': { data: { plan: 'pro' }, error: null },
    'organization_members.select': { data: [{ user_id: 'admin-1', role: 'owner' }], error: null },
    // The organization has no permission overrides.
    'role_permission_overrides.select': { data: [], error: null },
    'user_permission_overrides.select': { data: [], error: null },
  }).client;
  return GET(
    new Request('https://test.local/api/cron/auto-reorder', {
      headers: { authorization: 'Bearer test-cron-secret' },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/cron/auto-reorder — the admins’ notice', () => {
  it('says the purchase orders it marked as ordered were marked as ordered, never sent', async () => {
    const res = await run({ ...NONE, created: 3, sent: 1, heldForReview: 2 });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ orgsProcessed: 1, posCreated: 3, posSent: 1 });
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith({
      organizationId: 'org-1',
      userId: 'admin-1',
      type: 'purchase_order.auto_reorder',
      title: 'Automatic reorder ran',
      body: 'Auto-reorder created 3 purchase orders, 1 marked as ordered, 2 held for review.',
      link: '/dashboard/purchase-orders',
    });
  });

  it('says nothing of marking when the run only drafted, and stays quiet when it created nothing', async () => {
    await run({ ...NONE, created: 1 });
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Auto-reorder created 1 purchase order.' }),
    );

    createNotification.mockClear();
    await run(NONE);
    expect(createNotification).not.toHaveBeenCalled();
  });
});

/**
 * B106. A purchase order the run created and could not mark as ordered was
 * counted nowhere in the notice, and a run that created nothing told nobody
 * even when a purchase order could not be created. The owners and admins are
 * told now, once per run, whenever anything failed.
 */
describe('GET /api/cron/auto-reorder — the notice says what failed (B106)', () => {
  const bodies = () => createNotification.mock.calls.map(([a]) => (a as { body: string }).body);

  it('names the drafts that could not be marked as ordered, in the approved words', async () => {
    const res = await run({ ...NONE, created: 3, sent: 1, sendFailed: 2, supplierFailures: 2 });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ posCreated: 3, posSent: 1, posSendFailed: 2, posCreateFailed: 0 });
    // One notice for the run to the one owner, never one per purchase order.
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification).toHaveBeenCalledWith({
      organizationId: 'org-1',
      userId: 'admin-1',
      type: 'purchase_order.auto_reorder',
      title: 'Automatic reorder ran',
      body:
        'Auto-reorder created 3 purchase orders, 1 marked as ordered. ' +
        '2 purchase orders were created as drafts, but could not be marked as ordered. ' +
        'Open them in Purchase orders on the web and select Mark as ordered.',
      link: '/dashboard/purchase-orders',
    });
  });

  it('says it of one purchase order in the singular', async () => {
    await run({ ...NONE, created: 1, sendFailed: 1, supplierFailures: 1 });

    expect(bodies()).toEqual([
      'Auto-reorder created 1 purchase order. ' +
        '1 purchase order was created as a draft, but could not be marked as ordered. ' +
        'Open it in Purchase orders on the web and select Mark as ordered.',
    ]);
  });

  it('tells them once when nothing was created because a purchase order could not be created', async () => {
    const res = await run({ ...NONE, createFailed: 1, supplierFailures: 1 });

    expect(await res.json()).toMatchObject({ posCreated: 0, posCreateFailed: 1 });
    expect(bodies()).toEqual(['1 purchase order could not be created. The next run will try again.']);
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        type: 'purchase_order.auto_reorder',
        link: '/dashboard/purchase-orders',
      }),
    );
  });

  it('says both when some could not be created and some could not be marked as ordered', async () => {
    await run({ ...NONE, created: 2, sent: 1, sendFailed: 1, createFailed: 2, supplierFailures: 3 });

    expect(bodies()).toEqual([
      'Auto-reorder created 2 purchase orders, 1 marked as ordered. ' +
        '1 purchase order was created as a draft, but could not be marked as ordered. ' +
        'Open it in Purchase orders on the web and select Mark as ordered. ' +
        '2 purchase orders could not be created. The next run will try again.',
    ]);
  });

  it('a run with nothing created and nothing failed still tells nobody', async () => {
    await run({ ...NONE, skippedDuplicate: 4, skippedNoSupplier: 1 });
    expect(createNotification).not.toHaveBeenCalled();
  });
});

/**
 * The notice went to every accepted owner and admin by role, so an admin
 * whose purchase-order permissions an override took away was still told
 * about purchase orders they can no longer open or change. It goes now to
 * the owners and admins who hold both purchase_orders:manage and
 * purchase_orders:read with the organization's overrides applied. Nobody is
 * added: a manager or staff member granted the permission is not told.
 */
describe('GET /api/cron/auto-reorder — only owners and admins who still hold the purchase-order permissions', () => {
  const ACCEPTED = '2026-01-01T00:00:00Z';
  const member = (
    user_id: string,
    role: string,
    extra: {
      organization_id?: string;
      accepted_at?: string | null;
      impersonation_expires_at?: string;
    } = {},
  ) => ({
    organization_id: 'org-1',
    user_id,
    role,
    accepted_at: ACCEPTED,
    impersonation_expires_at: null,
    ...extra,
  });
  /** organization_members as stored. owner-1 comes first, so the run's own
   *  context (one owner or admin) is the owner. support-1 is an Act-as seat
   *  (an accepted owner row with an expiry); invited-admin-1 has not
   *  accepted; other-admin-1 is another organization's admin. */
  const MEMBERS = [
    member('owner-1', 'owner'),
    member('admin-1', 'admin'),
    member('admin-2', 'admin'),
    member('manager-1', 'manager'),
    member('staff-1', 'staff'),
    member('support-1', 'owner', { impersonation_expires_at: '2026-01-01T01:00:00Z' }),
    member('invited-admin-1', 'admin', { accepted_at: null }),
    member('other-admin-1', 'admin', { organization_id: 'org-2' }),
  ];
  type Override = { organization_id: string; permission: string; granted: boolean };
  const state: {
    roleOverrides: Array<Override & { role: string }>;
    userOverrides: Array<Override & { user_id: string }>;
    roleRead: QueryResult | null;
    userRead: QueryResult | null;
  } = { roleOverrides: [], userOverrides: [], roleRead: null, userRead: null };

  beforeEach(() => {
    state.roleOverrides = [];
    state.userOverrides = [];
    state.roleRead = null;
    state.userRead = null;
  });

  function runWithMembers() {
    summaryHolder.summary = { ...NONE, created: 2 };
    adminHolder.client = makeSupabaseStub({
      'organization_modules.select': (call: MockCall) =>
        call.args[0]?.[0] === 'organization_id, settings'
          ? {
              data: [
                {
                  organization_id: 'org-1',
                  settings: {
                    autoReorder: { enabled: true, mode: 'draft', maxAutoSendCents: null },
                  },
                },
              ],
              error: null,
            }
          : { data: [{ module_id: 'purchase_orders' }], error: null },
      'organization_modules.select.maybeSingle': {
        data: {
          settings: { autoReorder: { enabled: true, mode: 'draft', maxAutoSendCents: null } },
        },
        error: null,
      },
      'organizations.select': { data: { plan: 'pro' }, error: null },
      'organization_members.select': servedLikePostgrest(MEMBERS),
      'role_permission_overrides.select': (call: MockCall) =>
        state.roleRead ?? servedLikePostgrest(state.roleOverrides)(call),
      'user_permission_overrides.select': (call: MockCall) =>
        state.userRead ?? servedLikePostgrest(state.userOverrides)(call),
    }).client;
    return GET(
      new Request('https://test.local/api/cron/auto-reorder', {
        headers: { authorization: 'Bearer test-cron-secret' },
      }),
    );
  }

  const told = () =>
    createNotification.mock.calls.map(([a]) => (a as { userId: string }).userId).sort();
  const audienceReports = () =>
    vi
      .mocked(reportError)
      .mock.calls.filter(([, context]) => context.tag === 'cron.auto-reorder.admins');

  it('with no overrides, every accepted owner and admin of this organization is told, never an Act-as seat (unchanged)', async () => {
    const res = await runWithMembers();
    expect(res.status).toBe(200);
    expect(told()).toEqual(['admin-1', 'admin-2', 'owner-1']);
    for (const [args] of createNotification.mock.calls) {
      expect(args).toEqual({
        organizationId: 'org-1',
        userId: expect.any(String),
        type: 'purchase_order.auto_reorder',
        title: 'Automatic reorder ran',
        body: 'Auto-reorder created 2 purchase orders.',
        link: '/dashboard/purchase-orders',
      });
    }
    expect(audienceReports()).toEqual([]);
  });

  it("an admin whose purchase_orders:manage the admin's own override took away is not told", async () => {
    state.userOverrides = [
      {
        organization_id: 'org-1',
        user_id: 'admin-1',
        permission: 'purchase_orders:manage',
        granted: false,
      },
      // Another organization's override never applies.
      {
        organization_id: 'org-2',
        user_id: 'admin-2',
        permission: 'purchase_orders:manage',
        granted: false,
      },
    ];
    await runWithMembers();
    expect(told()).toEqual(['admin-2', 'owner-1']);
  });

  it("an admin whose purchase_orders:read the admin's own override took away is not told", async () => {
    state.userOverrides = [
      {
        organization_id: 'org-1',
        user_id: 'admin-2',
        permission: 'purchase_orders:read',
        granted: false,
      },
    ];
    await runWithMembers();
    expect(told()).toEqual(['admin-1', 'owner-1']);
  });

  it('a role override that takes purchase_orders:manage from admins leaves only the owner', async () => {
    state.roleOverrides = [
      {
        organization_id: 'org-1',
        role: 'admin',
        permission: 'purchase_orders:manage',
        granted: false,
      },
    ];
    await runWithMembers();
    expect(told()).toEqual(['owner-1']);
  });

  // A role override applies to its own role only: one that takes the
  // permission from managers does not take it from the admins.
  it('a role override that takes purchase_orders:manage from managers leaves the admins told', async () => {
    state.roleOverrides = [
      {
        organization_id: 'org-1',
        role: 'manager',
        permission: 'purchase_orders:manage',
        granted: false,
      },
    ];
    await runWithMembers();
    expect(told()).toEqual(['admin-1', 'admin-2', 'owner-1']);
  });

  it('the owner is told even when overrides name the owner', async () => {
    state.roleOverrides = [
      {
        organization_id: 'org-1',
        role: 'owner',
        permission: 'purchase_orders:manage',
        granted: false,
      },
    ];
    state.userOverrides = [
      {
        organization_id: 'org-1',
        user_id: 'owner-1',
        permission: 'purchase_orders:read',
        granted: false,
      },
    ];
    await runWithMembers();
    expect(told()).toEqual(['admin-1', 'admin-2', 'owner-1']);
  });

  it('a manager or staff member granted both permissions is not added', async () => {
    state.roleOverrides = [
      {
        organization_id: 'org-1',
        role: 'staff',
        permission: 'purchase_orders:manage',
        granted: true,
      },
    ];
    state.userOverrides = [
      {
        organization_id: 'org-1',
        user_id: 'manager-1',
        permission: 'purchase_orders:manage',
        granted: true,
      },
      {
        organization_id: 'org-1',
        user_id: 'staff-1',
        permission: 'purchase_orders:read',
        granted: true,
      },
    ];
    await runWithMembers();
    expect(told()).toEqual(['admin-1', 'admin-2', 'owner-1']);
  });

  it.each([
    [
      'the role override read',
      () => (state.roleRead = { data: null, error: { message: 'role overrides unavailable' } }),
      'role overrides unavailable',
    ],
    [
      'the member override read',
      () => (state.userRead = { data: null, error: { message: 'member overrides unavailable' } }),
      'member overrides unavailable',
    ],
  ])('when %s fails, nobody is told and it is reported once', async (_read, fail, message) => {
    fail();
    const res = await runWithMembers();
    expect(res.status).toBe(200);
    expect(createNotification).not.toHaveBeenCalled();
    const reports = audienceReports();
    expect(reports).toHaveLength(1);
    expect((reports[0]?.[0] as Error).message).toBe(message);
    expect(reports[0]?.[1]).toEqual({
      tag: 'cron.auto-reorder.admins',
      level: 'warning',
      extra: { orgId: 'org-1' },
    });
  });

  it.each(NOT_A_LIST)(
    '%s from an override read tells nobody and is reported once',
    async (_shape, answer) => {
      state.roleRead = answer;
      await runWithMembers();
      expect(createNotification).not.toHaveBeenCalled();
      const reports = audienceReports();
      expect(reports).toHaveLength(1);
      expect((reports[0]?.[0] as Error).message).toBe(
        `role_permission_overrides answered no list (status ${answer.status})`,
      );
    },
  );
});
