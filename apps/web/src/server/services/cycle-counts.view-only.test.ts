// A view-only member cannot save anything on a count. The real warehouse helpers and the
// real count read scope run here; only the database clients, the audit writer
// and the organization's timezone are stand-ins.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    throw new Error('the cookie client must not be used: the context brings its own');
  }),
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  readWarehousesForRequest: vi.fn(async () => ({ rows: [], failed: false })),
}));
vi.mock('@/lib/dashboard/cached-org', () => ({
  getCachedOrgTimezone: vi.fn(async () => 'America/Los_Angeles'),
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
const admin = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin.client }));

import { VIEW_ONLY_WRITE_REFUSED } from '@/lib/auth/warehouse';

import { audit } from './audit';
import { CycleCountsService } from './cycle-counts';

const VIEWER_DEFAULTS = [
  'members:read',
  'items:read',
  'locations:read',
  'categories:read',
  'suppliers:read',
  'purchase_orders:read',
  'orders:request',
  'maintenance_requests:submit',
];
const MEMBER_PERMISSIONS = new Set([...VIEWER_DEFAULTS, 'stock:adjust']);

/** The member's own client: the count header, their profile, their warehouse
 *  assignments and their membership row. */
function memberClient(o: {
  header: Record<string, unknown>;
  allWarehouses: boolean;
  extra?: Record<string, { data: unknown; error: null }>;
}) {
  return makeSupabaseStub({
    'cycle_counts.select': { data: o.header, error: null },
    'user_profiles.select': {
      data: { full_name: 'Vera Example', email: 'vera@example.test' },
      error: null,
    },
    'user_warehouse_assignments.select': {
      data: [{ warehouse_id: 'wh-a', is_primary: true }],
      error: null,
    },
    'organization_members.select': { data: { all_warehouses: o.allWarehouses }, error: null },
    ...o.extra,
  });
}

/** The service-role client: the count's line warehouses, then the notes read and write. */
function adminClient(lines: Array<{ warehouse_id: string | null }>) {
  return makeSupabaseStub({
    'cycle_count_lines.select': { data: lines, error: null },
    'cycle_counts.select': { data: { notes: 'Earlier note', updated_at: 'T1' }, error: null },
    'cycle_counts.update': { data: { id: 'cc-1' }, error: null },
  });
}

function service(
  stub: ReturnType<typeof makeSupabaseStub>,
  role: 'viewer' | 'staff' | 'manager' = 'viewer',
) {
  return new CycleCountsService(
    makeServiceContext(stub.client, { role, userId: 'member-1', permissions: MEMBER_PERMISSIONS }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  admin.client = null;
});

describe('a view-only member cannot save a count note', () => {
  const counts: Array<{
    name: string;
    header: Record<string, unknown>;
    allWarehouses: boolean;
    lines: Array<{ warehouse_id: string | null }>;
  }> = [
    {
      name: 'count 1',
      header: { id: 'cc-1', warehouse_id: 'wh-a', assigned_to: null, status: 'completed' },
      allWarehouses: true,
      lines: [],
    },
    {
      name: 'count 2',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'completed' },
      allWarehouses: true,
      lines: [{ warehouse_id: 'wh-a' }],
    },
    {
      name: 'count 3',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'completed' },
      allWarehouses: true,
      lines: [{ warehouse_id: null }],
    },
    {
      name: 'count 4',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'canceled' },
      allWarehouses: true,
      lines: [],
    },
    {
      name: 'count 5',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: 'member-1', status: 'canceled' },
      allWarehouses: false,
      lines: [],
    },
    {
      name: 'count 6',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: 'member-1', status: 'completed' },
      allWarehouses: false,
      lines: [{ warehouse_id: null }],
    },
  ];

  it.each(counts)('a view-only member cannot save a note ($name)', async (s) => {
    const a = adminClient(s.lines);
    admin.client = a.client;
    const svc = service(memberClient({ header: s.header, allWarehouses: s.allWarehouses }));

    const err = await svc.addNote('cc-1', 'A note').then(
      () => null,
      (e: unknown) => e as { code?: string; message?: string },
    );

    expect(err).toMatchObject({ code: 'forbidden', message: VIEW_ONLY_WRITE_REFUSED });
    expect(a.chainArgsAll.get('cycle_counts.update')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('a view-only member cannot save a note, and no line is read for it', async () => {
    const a = adminClient([{ warehouse_id: null }]);
    admin.client = a.client;
    const svc = service(
      memberClient({
        header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'completed' },
        allWarehouses: true,
      }),
    );
    await expect(svc.addNote('cc-1', 'A note')).rejects.toMatchObject({
      message: VIEW_ONLY_WRITE_REFUSED,
    });
    expect(a.chainArgsAll.get('cycle_count_lines.select')).toBeUndefined();
  });
});

describe('a view-only member cannot save the other count actions', () => {
  const openCount = {
    id: 'cc-1',
    warehouse_id: null,
    assigned_to: null,
    status: 'in_progress',
  };

  it('a view-only member cannot save a count entry', async () => {
    const a = adminClient([{ warehouse_id: null }]);
    admin.client = a.client;
    const member = memberClient({
      header: openCount,
      allWarehouses: true,
      extra: { 'cycle_count_lines.update': { data: null, error: null } },
    });
    await expect(
      service(member).recordCount({ cycleCountId: 'cc-1', lineId: 'line-1', countedQuantity: 3 }),
    ).rejects.toMatchObject({ code: 'forbidden', message: VIEW_ONLY_WRITE_REFUSED });
    expect(member.chainArgsAll.get('cycle_count_lines.update')).toBeUndefined();
  });

  it('a view-only member cannot start an AI shelf scan', async () => {
    const a = adminClient([{ warehouse_id: null }]);
    admin.client = a.client;
    const member = memberClient({ header: openCount, allWarehouses: true });
    await expect(service(member).getLineSetForAiScan('cc-1')).rejects.toMatchObject({
      code: 'forbidden',
      message: VIEW_ONLY_WRITE_REFUSED,
    });
  });
});

describe('a view-only member cannot release a count', () => {
  const released = { id: 'cc-1', status: 'in_progress', assigned_to: null };

  it('a view-only member cannot save a release', async () => {
    const member = memberClient({
      header: { id: 'cc-1', warehouse_id: 'wh-a', assigned_to: 'member-1', status: 'in_progress' },
      allWarehouses: false,
      extra: { 'rpc:release_cycle_count': { data: released, error: null } },
    });
    await expect(service(member).release('cc-1', 'Shift ended')).rejects.toMatchObject({
      code: 'forbidden',
      message: VIEW_ONLY_WRITE_REFUSED,
    });
    expect(member.rpcCalls.filter((c) => c.name === 'release_cycle_count')).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it.each(['staff', 'manager'] as const)('a %s member still releases a count', async (role) => {
    const member = memberClient({
      header: { id: 'cc-1', warehouse_id: 'wh-a', assigned_to: 'member-1', status: 'in_progress' },
      allWarehouses: false,
      extra: { 'rpc:release_cycle_count': { data: released, error: null } },
    });
    await expect(service(member, role).release('cc-1', 'Shift ended')).resolves.toMatchObject({
      id: 'cc-1',
    });
    expect(member.rpcCalls.filter((c) => c.name === 'release_cycle_count').length).toBe(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });
});

describe('members who may save are not affected', () => {
  it.each(['staff', 'manager'] as const)(
    'a %s member still saves a note',
    async (role) => {
      const a = adminClient([{ warehouse_id: null }]);
      admin.client = a.client;
      const svc = service(
        memberClient({
          header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'completed' },
          allWarehouses: true,
        }),
        role,
      );
      const out = await svc.addNote('cc-1', 'Recount on Friday');
      expect(out.notes).toMatch(/Vera Example\] Recount on Friday$/);
      expect(a.chainArgsAll.get('cycle_counts.update')?.length).toBe(1);
      expect(audit).toHaveBeenCalledTimes(1);
    },
  );
});
