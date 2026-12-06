import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportError } from '@/lib/error-reporter';
import {
  inFilters,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

import { noticeAudience, PURCHASE_ORDER_NOTICE_AUDIENCE } from './notice-audience';

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

/**
 * Who a purchase-order notice goes to, read past PostgREST's 1000-row answer
 * cap. servedLikePostgrest answers at most 1000 rows a request, as the server
 * does, so a read taken as complete after one full page loses the rest, and
 * an organization-wide read of the members' own overrides loses rows the same
 * way. The members are paged, and the members' own overrides are read for the
 * members just read only, at most 100 ids a request.
 */

const member = (user_id: string, role: string) => ({
  organization_id: 'org-1',
  user_id,
  role,
  accepted_at: '2026-01-01T00:00:00Z',
  impersonation_expires_at: null,
});
const pad = (i: number) => String(i).padStart(4, '0');
/** The owner and 1,200 admins: more than one full page. */
const MANY = [
  member('owner-1', 'owner'),
  ...Array.from({ length: 1200 }, (_, i) => member(`admin-${pad(i)}`, 'admin')),
];

type Override = { organization_id: string; user_id: string; permission: string; granted: boolean };
const state: { members: ReturnType<typeof member>[]; userOverrides: Override[] } = {
  members: [],
  userOverrides: [],
};

function stub() {
  return makeSupabaseStub({
    'organization_members.select': (call: MockCall) => servedLikePostgrest(state.members)(call),
    'role_permission_overrides.select': (call: MockCall) => servedLikePostgrest([])(call),
    'user_permission_overrides.select': (call: MockCall) =>
      servedLikePostgrest(state.userOverrides)(call),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  state.members = MANY;
  state.userOverrides = [];
});

describe('noticeAudience — reads past the 1000-row answer cap', () => {
  it('pages the members: every one of 1,201 owners and admins is in the audience', async () => {
    const s = stub();
    const audience = await noticeAudience(s.client as never, {
      organizationId: 'org-1',
      ...PURCHASE_ORDER_NOTICE_AUDIENCE,
      tag: 'test.notice-audience',
    });
    expect(audience).toHaveLength(1201);
    expect(new Set(audience)).toEqual(new Set(MANY.map((m) => m.user_id)));
    expect(s.chainsAll.get('organization_members.select')).toHaveLength(2);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reads the members' own overrides for the members read only, at most 100 ids a request, and applies one past the first page", async () => {
    state.userOverrides = [
      // admin-1100 is on the second page of members.
      {
        organization_id: 'org-1',
        user_id: 'admin-1100',
        permission: 'purchase_orders:manage',
        granted: false,
      },
      {
        organization_id: 'org-1',
        user_id: 'admin-0005',
        permission: 'purchase_orders:read',
        granted: false,
      },
    ];
    const s = stub();
    const audience = await noticeAudience(s.client as never, {
      organizationId: 'org-1',
      ...PURCHASE_ORDER_NOTICE_AUDIENCE,
      tag: 'test.notice-audience',
    });
    expect(audience).toHaveLength(1199);
    expect(audience).not.toContain('admin-1100');
    expect(audience).not.toContain('admin-0005');

    const methods = s.chainsAll.get('user_permission_overrides.select') ?? [];
    const args = s.chainArgsAll.get('user_permission_overrides.select') ?? [];
    const reads: MockCall[] = methods.map((m, i) => ({
      table: 'user_permission_overrides',
      op: 'select',
      methods: m,
      args: args[i] ?? [],
    }));
    expect(reads).toHaveLength(13);
    const asked = new Set<unknown>();
    for (const read of reads) {
      const ids = inFilters(read).find(([col]) => col === 'user_id')?.[1] ?? [];
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.length).toBeLessThanOrEqual(100);
      for (const id of ids) asked.add(id);
    }
    expect(asked).toEqual(new Set(MANY.map((m) => m.user_id)));
  });

  it("makes no read of the members' own overrides when there are no members", async () => {
    state.members = [];
    const s = stub();
    const audience = await noticeAudience(s.client as never, {
      organizationId: 'org-1',
      ...PURCHASE_ORDER_NOTICE_AUDIENCE,
      tag: 'test.notice-audience',
    });
    expect(audience).toEqual([]);
    expect(s.chainsAll.get('user_permission_overrides.select')).toBeUndefined();
  });

  it('sends a long list of member ids in batches of at most 100', async () => {
    const s = stub();
    const ids = MANY.slice(0, 250).map((m) => m.user_id);
    const audience = await noticeAudience(s.client as never, {
      organizationId: 'org-1',
      userIds: ids,
      permissions: ['purchase_orders:manage'],
      tag: 'test.notice-audience',
    });
    expect(new Set(audience)).toEqual(new Set(ids));
    const batches = (s.chainArgsAll.get('organization_members.select') ?? []).map(
      (args) =>
        (args.find((a) => a[0] === 'user_id' && Array.isArray(a[1]))?.[1] as unknown[] | undefined)
          ?.length,
    );
    expect(batches).toEqual([100, 100, 50]);
  });
});
