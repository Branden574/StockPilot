// Security invariant (S41, listed in scripts/security-test.sh): a write that
// read its row first and then changed no row is refused, with no audit row.

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULE_REGISTRY, type ModuleId } from '@stockpilot/core';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type QueryResult,
} from '@/test/supabase-mock';

vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('./notifications', () => ({ createNotification: vi.fn(async () => 'notif-1') }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => makeSupabaseStub().client }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('./lib/defer', () => ({ defer: vi.fn() }));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(async () => undefined),
}));

import { audit } from './audit';
import { BINS_MANAGERS_ONLY_COPY, BinsService } from './bins';
import {
  OrderRequestsService,
  PUBLIC_ORDERABLE_WAREHOUSES_OWNER_ADMIN_ONLY_COPY,
  PUBLIC_REQUEST_MESSAGE_OWNER_ADMIN_ONLY_COPY,
} from './order-requests';
import {
  MEMBER_CHARTERS_NOT_FOUND_COPY,
  MEMBER_CHARTERS_OWNER_ADMIN_ONLY_COPY,
  TeamService,
} from './team';
import {
  UOM_CONVERSION_DELETE_MANAGERS_ONLY_COPY,
  UOM_CONVERSION_WRITE_MANAGERS_ONLY_COPY,
  UomConversionsService,
} from './uom-conversions';
import {
  VENDOR_MAPPING_DELETE_MANAGERS_ONLY_COPY,
  VendorItemMappingsService,
} from './vendor-item-mappings';

/**
 * Settings writes that the audit log missed, and refusals that read as
 * something else (B111):
 *
 *   - the public request message and a warehouse's Open or Closed switch are
 *     recorded when they change, and only when the save changed a row; the
 *     message's words are never stored;
 *   - adding or archiving a bin that the database refuses (it lets only
 *     managers and above write bins) says so, instead of "An internal error
 *     occurred" or "Bin not found.";
 *   - a member's charters are changed by owners and admins only, the delete
 *     asks for its rows back, and a delete that removed nothing records
 *     nothing;
 *   - deleting a unit conversion or a vendor item mapping that the database
 *     refused says only managers can, instead of "not found".
 */

const ORG = 'org-settings';
const ALL_MODULES = new Set(Object.keys(MODULE_REGISTRY) as ModuleId[]);
const WAREHOUSE = '0a0a0a0a-0000-4000-8000-0000000000e1';
const BIN = '0b0b0b0b-0000-4000-8000-0000000000b1';
const MEMBER = '0c0c0c0c-0000-4000-8000-0000000000c1';
const NORTH = '0d0d0d0d-0000-4000-8000-0000000000d1';
const SOUTH = '0d0d0d0d-0000-4000-8000-0000000000d2';
const EAST = '0d0d0d0d-0000-4000-8000-0000000000d3';
const ROW = '0e0e0e0e-0000-4000-8000-0000000000f1';

type Results = Record<string, QueryResult | ReturnType<typeof servedLikePostgrest>>;

function ctx(
  stub: ReturnType<typeof makeSupabaseStub>,
  opts: { role?: 'owner' | 'admin' | 'manager' | 'staff'; permissions?: string[] } = {},
) {
  return makeServiceContext(stub.client, {
    organizationId: ORG,
    role: opts.role ?? 'admin',
    enabledModules: ALL_MODULES,
    ...(opts.permissions ? { permissions: new Set(opts.permissions) } : {}),
  }) as never;
}

beforeEach(() => vi.clearAllMocks());

describe('public request settings are recorded in the audit log', () => {
  const MESSAGE = 'Order by Thursday noon for Friday delivery';

  function orgStub(blurb: string | null, update: QueryResult): ReturnType<typeof makeSupabaseStub> {
    return makeSupabaseStub({
      'organizations.select': { data: { public_request_blurb: blurb }, error: null },
      'organizations.update': update,
    } as Results);
  }

  it('a changed message writes one row naming the change, without the words', async () => {
    const stub = orgStub(null, { data: { id: ORG }, error: null });
    await new OrderRequestsService(ctx(stub)).setBlurb(MESSAGE);

    expect(audit).toHaveBeenCalledTimes(1);
    const [payload, auditCtx] = vi.mocked(audit).mock.calls[0]!;
    expect(payload).toEqual({
      event: 'organization.updated',
      entityType: 'organization',
      entityId: ORG,
      extra: { changed_keys: ['public_request_blurb'], had_blurb: false, has_blurb: true },
    });
    expect(JSON.stringify(payload)).not.toContain('Thursday');
    expect(auditCtx).toMatchObject({ organizationId: ORG });
    // The update asked for its row back.
    expect(stub.chains.get('organizations.update')).toContain('select');
  });

  it('a cleared message is recorded as cleared, without the old words', async () => {
    const stub = orgStub(MESSAGE, { data: { id: ORG }, error: null });
    await new OrderRequestsService(ctx(stub)).setBlurb(null);

    const payload = vi.mocked(audit).mock.calls[0]![0];
    expect(payload.extra).toEqual({
      changed_keys: ['public_request_blurb'],
      had_blurb: true,
      has_blurb: false,
    });
    expect(JSON.stringify(payload)).not.toContain('Thursday');
  });

  it('a message saved unchanged records nothing', async () => {
    const stub = orgStub(MESSAGE, { data: { id: ORG }, error: null });
    await new OrderRequestsService(ctx(stub)).setBlurb(MESSAGE);
    expect(audit).not.toHaveBeenCalled();
  });

  it('a message update the row policy refused says only owners and admins can change it, and records nothing', async () => {
    const stub = orgStub(null, { data: null, error: null });
    await expect(new OrderRequestsService(ctx(stub)).setBlurb(MESSAGE)).rejects.toMatchObject({
      code: 'forbidden',
      message: PUBLIC_REQUEST_MESSAGE_OWNER_ADMIN_ONLY_COPY,
    });
    expect(PUBLIC_REQUEST_MESSAGE_OWNER_ADMIN_ONLY_COPY).toBe(
      'Only owners and admins can change the request page message.',
    );
    expect(audit).not.toHaveBeenCalled();
  });

  function warehouseStub(isOpen: boolean, update: QueryResult) {
    return makeSupabaseStub({
      'warehouses.select': servedLikePostgrest([
        { id: WAREHOUSE, organization_id: ORG, is_public_orderable: isOpen },
      ]),
      'warehouses.update': update,
    } as Results);
  }

  it("opening a warehouse to public orders records the warehouse's before and after", async () => {
    const stub = warehouseStub(false, { data: { id: WAREHOUSE }, error: null });
    await new OrderRequestsService(ctx(stub)).setWarehousePublicOrderable(WAREHOUSE, true);

    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual({
      event: 'warehouse.updated',
      entityType: 'warehouse',
      entityId: WAREHOUSE,
      warehouseId: WAREHOUSE,
      before: { is_public_orderable: false },
      after: { is_public_orderable: true },
    });
  });

  it('a switch saved unchanged records nothing', async () => {
    const stub = warehouseStub(true, { data: { id: WAREHOUSE }, error: null });
    await new OrderRequestsService(ctx(stub)).setWarehousePublicOrderable(WAREHOUSE, true);
    expect(audit).not.toHaveBeenCalled();
  });

  it('a switch the row policy refused says only owners and admins can change it, and records nothing', async () => {
    const stub = warehouseStub(false, { data: null, error: null });
    await expect(
      new OrderRequestsService(ctx(stub)).setWarehousePublicOrderable(WAREHOUSE, true),
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: PUBLIC_ORDERABLE_WAREHOUSES_OWNER_ADMIN_ONLY_COPY,
    });
    expect(PUBLIC_ORDERABLE_WAREHOUSES_OWNER_ADMIN_ONLY_COPY).toBe(
      'Only owners and admins can change which warehouses take requests.',
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it('a warehouse that is not in this organization is not found before anything is written', async () => {
    const stub = makeSupabaseStub({
      'warehouses.select': servedLikePostgrest([
        { id: WAREHOUSE, organization_id: 'org-other', is_public_orderable: false },
      ]),
    } as Results);
    await expect(
      new OrderRequestsService(ctx(stub)).setWarehousePublicOrderable(WAREHOUSE, true),
    ).rejects.toMatchObject({ code: 'not_found', message: 'Warehouse not found.' });
    expect(stub.chainsAll.get('warehouses.update')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe('a bin write the database refused says only managers can', () => {
  // A member below manager who was given Manage locations: the app gate lets
  // them through, the bins_write row policy does not.
  const granted = { role: 'staff' as const, permissions: ['locations:manage', 'locations:read'] };

  function binStub(results: Results) {
    return makeSupabaseStub({
      'warehouses.select': { data: { id: WAREHOUSE }, error: null },
      ...results,
    } as Results);
  }

  const input = {
    warehouseId: WAREHOUSE,
    code: 'A-01',
    name: 'Aisle 1',
    binType: 'storage' as const,
  };

  it('adding a bin the database refused (permission denied) says so', async () => {
    const stub = binStub({
      'bins.insert': {
        data: null,
        error: {
          code: '42501',
          message: 'new row violates row-level security policy for table "bins"',
        },
      },
    });
    await expect(new BinsService(ctx(stub, granted)).create(input)).rejects.toMatchObject({
      code: 'forbidden',
      message: BINS_MANAGERS_ONLY_COPY,
    });
    expect(BINS_MANAGERS_ONLY_COPY).toBe('Only managers can add or archive bins.');
    expect(audit).not.toHaveBeenCalled();
  });

  it('any other insert failure stays an internal error, not the managers sentence', async () => {
    const stub = binStub({
      'bins.insert': {
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      },
    });
    await expect(new BinsService(ctx(stub, granted)).create(input)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('archiving a bin whose update changed no row says only managers can, and records nothing', async () => {
    const stub = binStub({
      'bins.select': { data: { warehouse_id: WAREHOUSE }, error: null },
      'bins.update': { data: null, error: null },
    });
    await expect(new BinsService(ctx(stub, granted)).archive(BIN)).rejects.toMatchObject({
      code: 'forbidden',
      message: BINS_MANAGERS_ONLY_COPY,
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it('a bin that is not in this organization is still not found', async () => {
    const stub = binStub({ 'bins.select': { data: null, error: null } });
    await expect(new BinsService(ctx(stub, granted)).archive(BIN)).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(stub.chainsAll.get('bins.update')).toBeUndefined();
  });

  it('a manager archives the bin and it is recorded', async () => {
    const stub = binStub({
      'bins.select': { data: { warehouse_id: WAREHOUSE }, error: null },
      'bins.update': { data: { id: BIN }, error: null },
    });
    await new BinsService(ctx(stub, { role: 'manager' })).archive(BIN);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'bin.archived', entityId: BIN }),
      expect.anything(),
    );
  });
});

describe("a member's charters are changed by owners and admins, and only what was removed is recorded", () => {
  function teamStub(
    existing: Array<{ id: string; charter_id: string | null }>,
    deleted: QueryResult,
  ) {
    return makeSupabaseStub({
      'organization_members.select': { data: [{ user_id: MEMBER }], error: null },
      'warehouses.select': { data: [{ id: WAREHOUSE }], error: null },
      'user_warehouse_assignments.select': {
        data: existing.map((r) => ({ ...r, is_primary: false })),
        error: null,
      },
      'user_warehouse_assignments.delete': deleted,
      'charters.select': { data: null, error: null, count: 3 },
      'warehouse_charters.select': { data: null, error: null, count: 3 },
    } as Results);
  }

  it('a manager given Invite members is refused before anything is read or written', async () => {
    const stub = teamStub([{ id: 'r-north', charter_id: NORTH }], { data: [], error: null });
    await expect(
      new TeamService(
        ctx(stub, { role: 'manager', permissions: ['members:invite', 'members:read'] }),
      ).setMemberCharterAssignments({ userId: MEMBER, warehouseId: WAREHOUSE, charterIds: [] }),
    ).rejects.toMatchObject({ code: 'forbidden', message: MEMBER_CHARTERS_OWNER_ADMIN_ONLY_COPY });
    expect(stub.fromCalls).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('the delete asks for its rows back, and one that removed nothing is not found with no audit row', async () => {
    const stub = teamStub(
      [
        { id: 'r-north', charter_id: NORTH },
        { id: 'r-south', charter_id: SOUTH },
      ],
      { data: [], error: null },
    );
    await expect(
      new TeamService(ctx(stub)).setMemberCharterAssignments({
        userId: MEMBER,
        warehouseId: WAREHOUSE,
        charterIds: [NORTH],
      }),
    ).rejects.toMatchObject({ code: 'not_found', message: MEMBER_CHARTERS_NOT_FOUND_COPY });
    expect(stub.chains.get('user_warehouse_assignments.delete')).toContain('select');
    expect(stub.chainsAll.get('user_warehouse_assignments.insert')).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });

  it('a row that was already gone is left out of what the save is recorded as removing', async () => {
    const stub = teamStub(
      [
        { id: 'r-north', charter_id: NORTH },
        { id: 'r-south', charter_id: SOUTH },
        { id: 'r-east', charter_id: EAST },
      ],
      // Asked to remove South and East; only South was still there.
      { data: [{ id: 'r-south' }], error: null },
    );
    await new TeamService(ctx(stub)).setMemberCharterAssignments({
      userId: MEMBER,
      warehouseId: WAREHOUSE,
      charterIds: [NORTH],
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual({
      event: 'user.warehouse.changed',
      entityType: 'user',
      entityId: MEMBER,
      warehouseId: WAREHOUSE,
      before: { charterIds: [NORTH, SOUTH] },
      after: { charterIds: [NORTH] },
    });
  });

  it('an owner narrowing the charters is recorded with every removed charter', async () => {
    const stub = teamStub(
      [
        { id: 'r-north', charter_id: NORTH },
        { id: 'r-south', charter_id: SOUTH },
      ],
      { data: [{ id: 'r-south' }], error: null },
    );
    await new TeamService(ctx(stub, { role: 'owner' })).setMemberCharterAssignments({
      userId: MEMBER,
      warehouseId: WAREHOUSE,
      charterIds: [NORTH],
    });
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({
      before: { charterIds: [NORTH, SOUTH] },
      after: { charterIds: [NORTH] },
    });
  });
});

describe('a unit conversion or vendor mapping delete the database refused says only managers can', () => {
  const staffWithItems = { role: 'staff' as const };
  const grantedPo = { role: 'staff' as const, permissions: ['purchase_orders:manage'] };

  it('a conversion still there after a delete that removed nothing: only managers can', async () => {
    const stub = makeSupabaseStub({
      'uom_conversions.delete': { data: null, error: null },
      'uom_conversions.select': servedLikePostgrest([{ id: ROW, organization_id: ORG }]),
    } as Results);
    await expect(
      new UomConversionsService(ctx(stub, staffWithItems)).delete(ROW),
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: UOM_CONVERSION_DELETE_MANAGERS_ONLY_COPY,
    });
    expect(UOM_CONVERSION_DELETE_MANAGERS_ONLY_COPY).toBe(
      'Only managers can delete unit conversions.',
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it('a conversion that is not there is still not found', async () => {
    const stub = makeSupabaseStub({
      'uom_conversions.delete': { data: null, error: null },
      'uom_conversions.select': servedLikePostgrest([]),
    } as Results);
    await expect(
      new UomConversionsService(ctx(stub, staffWithItems)).delete(ROW),
    ).rejects.toMatchObject({
      code: 'not_found',
      message: 'Unit conversion not found.',
    });
  });

  it('a conversion save below the manager role is refused before any read or write, with the plain sentence', async () => {
    const stub = makeSupabaseStub({} as Results);
    await expect(
      new UomConversionsService(ctx(stub, staffWithItems)).upsert({
        itemId: ROW,
        fromUom: 'case',
        toUom: 'each',
        numerator: 12,
        denominator: 1,
        roundingRule: 'round',
      } as never),
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: UOM_CONVERSION_WRITE_MANAGERS_ONLY_COPY,
    });
    expect(UOM_CONVERSION_WRITE_MANAGERS_ONLY_COPY).toBe(
      'Only managers and admins can change unit conversions.',
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it('a mapping still there after a delete that removed nothing: only managers can', async () => {
    const stub = makeSupabaseStub({
      'vendor_item_mappings.delete': { data: null, error: null },
      'vendor_item_mappings.select': servedLikePostgrest([{ id: ROW, organization_id: ORG }]),
    } as Results);
    await expect(
      new VendorItemMappingsService(ctx(stub, grantedPo)).delete(ROW),
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: VENDOR_MAPPING_DELETE_MANAGERS_ONLY_COPY,
    });
    expect(VENDOR_MAPPING_DELETE_MANAGERS_ONLY_COPY).toBe(
      'Only managers can delete vendor item mappings.',
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it('a mapping that is not there is still not found', async () => {
    const stub = makeSupabaseStub({
      'vendor_item_mappings.delete': { data: null, error: null },
      'vendor_item_mappings.select': servedLikePostgrest([]),
    } as Results);
    await expect(
      new VendorItemMappingsService(ctx(stub, grantedPo)).delete(ROW),
    ).rejects.toMatchObject({
      code: 'not_found',
      message: 'Vendor item mapping not found.',
    });
  });
});
