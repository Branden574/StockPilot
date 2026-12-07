// A view-only member saves nothing on a count, whatever permission they were
// given and whatever the count's shape. The real warehouse helpers and the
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
const WITH_STOCK_ADJUST = new Set([...VIEWER_DEFAULTS, 'stock:adjust']);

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
    makeServiceContext(stub.client, { role, userId: 'member-1', permissions: WITH_STOCK_ADJUST }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  admin.client = null;
});

describe('a view-only member is refused a count note', () => {
  const shapes: Array<{
    name: string;
    header: Record<string, unknown>;
    allWarehouses: boolean;
    lines: Array<{ warehouse_id: string | null }>;
  }> = [
    {
      name: 'a count with a warehouse',
      header: { id: 'cc-1', warehouse_id: 'wh-a', assigned_to: null, status: 'completed' },
      allWarehouses: true,
      lines: [],
    },
    {
      name: 'a count with no warehouse whose line has one',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'completed' },
      allWarehouses: true,
      lines: [{ warehouse_id: 'wh-a' }],
    },
    {
      name: 'a count with no warehouse whose only line has none (member with every warehouse)',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'completed' },
      allWarehouses: true,
      lines: [{ warehouse_id: null }],
    },
    {
      name: 'a count with no warehouse and no lines (member with every warehouse)',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: null, status: 'canceled' },
      allWarehouses: true,
      lines: [],
    },
    {
      name: 'a count with no warehouse and no lines that is assigned to the member',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: 'member-1', status: 'canceled' },
      allWarehouses: false,
      lines: [],
    },
    {
      name: 'a count with no warehouse whose line has none, assigned to the member',
      header: { id: 'cc-1', warehouse_id: null, assigned_to: 'member-1', status: 'completed' },
      allWarehouses: false,
      lines: [{ warehouse_id: null }],
    },
  ];

  it.each(shapes)('$name: refused with the view-only sentence, nothing written', async (s) => {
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

  it('is refused before the line warehouses are read', async () => {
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

describe('a view-only member is refused the other count saves the same way', () => {
  const openNoWarehouse = {
    id: 'cc-1',
    warehouse_id: null,
    assigned_to: null,
    status: 'in_progress',
  };

  it('a count entry is refused and no line is written', async () => {
    const a = adminClient([{ warehouse_id: null }]);
    admin.client = a.client;
    const member = memberClient({
      header: openNoWarehouse,
      allWarehouses: true,
      extra: { 'cycle_count_lines.update': { data: null, error: null } },
    });
    await expect(
      service(member).recordCount({ cycleCountId: 'cc-1', lineId: 'line-1', countedQuantity: 3 }),
    ).rejects.toMatchObject({ code: 'forbidden', message: VIEW_ONLY_WRITE_REFUSED });
    expect(member.chainArgsAll.get('cycle_count_lines.update')).toBeUndefined();
  });

  it('the check before an AI shelf scan is refused', async () => {
    const a = adminClient([{ warehouse_id: null }]);
    admin.client = a.client;
    const member = memberClient({ header: openNoWarehouse, allWarehouses: true });
    await expect(service(member).getLineSetForAiScan('cc-1')).rejects.toMatchObject({
      code: 'forbidden',
      message: VIEW_ONLY_WRITE_REFUSED,
    });
  });
});

describe('members who may save are not affected', () => {
  it.each(['staff', 'manager'] as const)(
    'a %s member with every warehouse still adds a note to a count with no warehouse',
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
