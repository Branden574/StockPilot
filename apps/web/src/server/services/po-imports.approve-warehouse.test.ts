import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * Approving an import drafts a purchase order, so it asks what drafting one
 * asks: View purchase orders, and below manager write access to the
 * destination's warehouse (staff assigned to it; never a viewer). A refusal
 * comes before anything is read or written; a failed read of the caller's own
 * access refuses as retryable.
 *
 * assertWarehouseAccess is modelled on lib/auth/warehouse.ts: a viewer never
 * writes; anyone else writes where `writableIds` (or all access) says; an
 * unreadable access list refuses with `accessUnreadable`.
 */

const { mockAccess, mockAssert, ForbiddenError, assertLikeTheModule } = vi.hoisted(() => {
  class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
    readonly accessUnreadable: boolean;
    constructor(message = 'Forbidden', opts: { accessUnreadable?: boolean } = {}) {
      super(message);
      this.accessUnreadable = opts.accessUnreadable === true;
    }
  }
  const mockAccess = vi.fn();
  const assertLikeTheModule = async (
    warehouseId: string,
    op: 'read' | 'write',
    ctx: { role: string },
  ) => {
    if (op === 'write' && ctx.role === 'viewer') {
      throw new ForbiddenError('Read-only auditor cannot perform write operations.');
    }
    const access = (await mockAccess(ctx)) as {
      readableIds: string[];
      writableIds: string[];
      hasAllAccess: boolean;
      unreadable?: boolean;
    };
    if (access.hasAllAccess) return;
    const allowed = op === 'write' ? access.writableIds : access.readableIds;
    if (!allowed.includes(warehouseId)) {
      throw new ForbiddenError("You don't have access to this warehouse. Ask an admin to add you to it on the Team page.", {
        accessUnreadable: access.unreadable === true,
      });
    }
  };
  return { mockAccess, mockAssert: vi.fn(), ForbiddenError, assertLikeTheModule };
});

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: mockAccess,
  assertWarehouseAccess: mockAssert,
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError,
}));

const { mockAudit } = vi.hoisted(() => ({ mockAudit: vi.fn(async () => {}) }));
vi.mock('./audit', () => ({ audit: mockAudit, auditMany: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { ServiceError } from './context';
import { PO_IMPORT_WAREHOUSE_REFUSED_COPY, PoImportsService } from './po-imports';

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const VENDOR_ID = '33333333-3333-4333-8333-333333333333';
const WH = '44444444-4444-4444-8444-444444444444';
const LOC = '55555555-5555-4555-8555-555555555555';

const LINE = {
  id: 'line-1',
  po_import_id: IMPORT_ID,
  line_number: 1,
  line_type: 'inventory',
  description: 'Widget',
  qty_ordered_original: 3,
  unit_cost: 4,
  line_total: 12,
  item_id: 'itm-1',
  item_created: false,
  mapping_confidence: null,
  jersey_number: null,
  variant_size: null,
  variant_size_original: null,
  variant_size_system: null,
  variant_color: null,
  player_name: null,
  group_hint: null,
  serial_hint: null,
};

const BOTH = new Set(['purchase_orders:manage', 'purchase_orders:read']);
const MANAGE_ONLY = new Set(['purchase_orders:manage']);

type Role = 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';

function makeApprove(
  role: Role,
  permissions: ReadonlySet<string> = BOTH,
  commit: { data: unknown; error: { message: string; code?: string } | null } = { data: 'po-1', error: null },
) {
  const stub = makeSupabaseStub({
    'po_imports.select': {
      data: {
        id: IMPORT_ID,
        organization_id: 'org-test',
        status: 'parsed',
        warehouse_id: WH,
        approved_po_id: null,
        approved_at: null,
        approved_by: null,
      },
      error: null,
    },
    'po_import_lines.select': { data: [LINE], error: null },
    'locations.select': { data: { id: LOC }, error: null },
    'organization_modules.select': { data: { settings: {} }, error: null },
    'rpc:next_po_number': { data: 'PO-500', error: null },
    'rpc:approve_po_import_commit': commit,
    'inventory_items.update': { data: null, error: null },
  });
  const svc = new (PoImportsService as unknown as new (ctx: unknown) => PoImportsService)(
    makeServiceContext(stub.client, {
      organizationId: 'org-test',
      role,
      permissions,
      enabledModules: new Set<ModuleId>(['inventory', 'po_imports']),
    }),
  );
  return { svc, stub };
}

const APPROVE_INPUT = {
  poImportId: IMPORT_ID,
  vendorId: VENDOR_ID,
  warehouseId: WH,
  locationId: LOC,
  lineOverrides: [],
};

const commitCalls = (stub: ReturnType<typeof makeSupabaseStub>) =>
  stub.rpcCalls.filter((c) => c.name === 'approve_po_import_commit');

/** Nothing read from the import and nothing written for it. */
function expectUntouched(stub: ReturnType<typeof makeSupabaseStub>) {
  expect(stub.chainsAll.get('po_imports.select')).toBeUndefined();
  expect(stub.chainsAll.get('po_imports.update')).toBeUndefined();
  expect(stub.chainsAll.get('po_import_lines.update')).toBeUndefined();
  expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
  expect(stub.chainsAll.get('inventory_items.insert')).toBeUndefined();
  expect(commitCalls(stub)).toEqual([]);
  expect(mockAudit).not.toHaveBeenCalled();
}

const STAFF_IN_WH = { readableIds: [WH], writableIds: [WH], hasAllAccess: false };
const VIEWER_IN_WH = { readableIds: [WH], writableIds: [], hasAllAccess: false };
const ELSEWHERE = { readableIds: ['other-wh'], writableIds: ['other-wh'], hasAllAccess: false };
const UNREADABLE = { readableIds: [], writableIds: [], hasAllAccess: false, unreadable: true };

beforeEach(() => {
  vi.clearAllMocks();
  mockAssert.mockImplementation(assertLikeTheModule);
});

describe('PoImportsService.approve asks what drafting a purchase order asks', () => {
  it('staff holding Manage and View who may change the warehouse approve the import', async () => {
    mockAccess.mockResolvedValue(STAFF_IN_WH);
    const { svc, stub } = makeApprove('staff');

    await expect(svc.approve(APPROVE_INPUT as never)).resolves.toEqual({ poId: 'po-1' });
    expect(commitCalls(stub)).toHaveLength(1);
    // Asked at the start and again for the place the approval settles on.
    expect(mockAssert.mock.calls.every((c) => c[0] === WH && c[1] === 'write')).toBe(true);
    expect(mockAssert.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it('staff who are not assigned to the warehouse are refused in words before anything is read or written', async () => {
    mockAccess.mockResolvedValue(ELSEWHERE);
    const { svc, stub } = makeApprove('staff');

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('forbidden');
    expect((err as ServiceError).message).toBe(PO_IMPORT_WAREHOUSE_REFUSED_COPY);
    expectUntouched(stub);
  });

  it('a viewer holding Manage and View, who only views the warehouse, is refused', async () => {
    mockAccess.mockResolvedValue(VIEWER_IN_WH);
    const { svc, stub } = makeApprove('viewer');

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect((err as ServiceError).code).toBe('forbidden');
    expect((err as ServiceError).message).toBe(PO_IMPORT_WAREHOUSE_REFUSED_COPY);
    expectUntouched(stub);
  });

  it('a manager without View purchase orders is refused in the permission\'s words', async () => {
    mockAccess.mockResolvedValue({ readableIds: [WH], writableIds: [WH], hasAllAccess: true });
    const { svc, stub } = makeApprove('manager', MANAGE_ONLY);

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect((err as ServiceError).code).toBe('forbidden');
    expect((err as ServiceError).message).toBe('Missing permission: purchase_orders:read');
    expectUntouched(stub);
  });

  it('staff without View purchase orders are refused before their warehouses are read', async () => {
    mockAccess.mockResolvedValue(STAFF_IN_WH);
    const { svc, stub } = makeApprove('staff', MANAGE_ONLY);

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect((err as ServiceError).message).toBe('Missing permission: purchase_orders:read');
    expect(mockAssert).not.toHaveBeenCalled();
    expectUntouched(stub);
  });

  it('a failed read of the caller\'s own access refuses as retryable, with nothing changed', async () => {
    mockAccess.mockResolvedValue(UNREADABLE);
    const { svc, stub } = makeApprove('staff');

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect((err as ServiceError).code).toBe('conflict');
    expect((err as ServiceError).details).toMatchObject({ retryable: true });
    expectUntouched(stub);
  });

  it('the database\'s own warehouse refusal (an access change in between) is said in the same words', async () => {
    mockAccess.mockResolvedValue(STAFF_IN_WH);
    const { svc, stub } = makeApprove('staff', BOTH, {
      data: null,
      error: { message: 'destination_warehouse_forbidden', code: '42501' },
    });

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect(commitCalls(stub)).toHaveLength(1);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('forbidden');
    expect((err as ServiceError).message).toBe(PO_IMPORT_WAREHOUSE_REFUSED_COPY);
  });

  it('the database\'s own permission refusal (an access change in between) is said in the View check\'s words', async () => {
    mockAccess.mockResolvedValue(STAFF_IN_WH);
    const { svc, stub } = makeApprove('staff', BOTH, {
      data: null,
      error: { message: 'forbidden', code: '42501' },
    });

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect(commitCalls(stub)).toHaveLength(1);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('forbidden');
    expect((err as ServiceError).message).toBe('Missing permission: purchase_orders:read');
  });

  it('a privilege error from the database is not taken for the permission refusal', async () => {
    const { svc } = makeApprove('manager', BOTH, {
      data: null,
      error: { message: 'permission denied for function approve_po_import_commit', code: '42501' },
    });

    const err = await svc.approve(APPROVE_INPUT as never).catch((e: unknown) => e);

    expect((err as ServiceError).code).toBe('internal_error');
  });

  it.each(['manager', 'admin', 'owner'] as const)(
    'a %s holding both permissions approves without a warehouse access read (the role is the rule)',
    async (role) => {
      const { svc, stub } = makeApprove(role);

      await expect(svc.approve(APPROVE_INPUT as never)).resolves.toEqual({ poId: 'po-1' });
      expect(commitCalls(stub)).toHaveLength(1);
      expect(mockAssert).not.toHaveBeenCalled();
    },
  );
});
