import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CHARTER_NOT_YOURS_COPY } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * Approving a PO import with an ownership charter moves the items the import
 * just created into that charter. The member must work in the charter they
 * land in and the one they leave, and the whole step is asked once, before
 * its first write: a refusal leaves the import untouched.
 */

vi.mock('@/lib/auth/warehouse', () => ({
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class ForbiddenError extends Error {},
  WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE: "Your warehouse access couldn't be checked just now.",
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./inventory', () => ({
  InventoryService: class {
    create = vi.fn(async () => ({ id: 'itm-new-sibling' }));
  },
}));
vi.mock('@/lib/po-parser', () => ({ parsePoFile: vi.fn() }));
vi.mock('@/lib/po-scan/extract', () => ({ extractPoFromMedia: vi.fn(), SCAN_MODEL_NAME: 'mock' }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { PoImportsService } from './po-imports';

const IMPORT_ID = 'imp-1';
const WH = 'aaaaaaaa-0000-0000-0000-000000000001';
const TARGET = 'chr-target';
const CHARTER_B = 'chr-billto';
const OWN = 'chr-own';
const OTHER = 'chr-other';

beforeEach(() => vi.clearAllMocks());

function item(id: string, charter: string) {
  return {
    id,
    sku: `SKU-${id}`,
    name: `Item ${id}`,
    barcode: null,
    charter_id: charter,
    unit_cost: 4,
    retail_price: 9,
    category_id: null,
    supplier_id: null,
    warehouse_id: WH,
    unit_of_measure: 'unit',
    item_type: 'product',
    tracking_type: 'none',
  };
}

function makeStub(assignments: Array<{ warehouse_id: string; charter_id: string | null }>) {
  const charterAnswers = [{ id: CHARTER_B }, { id: TARGET }];
  let charterCall = 0;
  let lineSelectCall = 0;
  const line = (n: number) => ({
    id: `line-${n}`,
    line_number: n,
    line_type: 'inventory',
    item_id: `itm-${n}`,
    item_created: true,
    qty_ordered_original: 3,
    unit_cost: 4,
    line_total: 12,
  });
  return makeSupabaseStub({
    'po_imports.select': {
      data: { id: IMPORT_ID, organization_id: 'org-test', status: 'parsed', warehouse_id: WH },
      error: null,
    },
    'po_import_lines.select': () => {
      lineSelectCall += 1;
      return lineSelectCall === 1 ? { data: [line(1), line(2)], error: null } : { data: [], error: null };
    },
    'charters.select.maybeSingle': () => {
      const answer = charterAnswers[charterCall] ?? null;
      charterCall += 1;
      return { data: answer, error: null };
    },
    // Item 1 is in a charter the member works in, item 2 in one they do not.
    'inventory_items.select': { data: [item('itm-1', OWN), item('itm-2', OTHER)], error: null },
    'inventory_items.select.maybeSingle': { data: null, error: null },
    'user_warehouse_assignments.select': { data: assignments, error: null },
    'rpc:next_po_number': { data: 'PO-500', error: null },
    'locations.select': { data: { id: 'loc-1' }, error: null },
    'rpc:approve_po_import_commit': { data: 'po-new', error: null },
    'inventory_items.update': { data: null, error: null },
    'po_import_lines.update': { data: { id: 'line-1' }, error: null },
  });
}

function approve(stub: ReturnType<typeof makeSupabaseStub>, role: 'staff' | 'manager') {
  const svc = new PoImportsService(makeServiceContext(stub.client, {
      role,
      permissions: new Set(['purchase_orders:manage', 'purchase_orders:approve', 'purchase_orders:create', 'purchase_orders:read', 'items:create', 'items:update', 'po_imports:manage']),
    }) as never);
  return svc.approve({
    poImportId: IMPORT_ID,
    vendorId: 'vendor-1',
    warehouseId: WH,
    locationId: 'loc-1',
    itemCharterId: TARGET,
    charterId: CHARTER_B,
    lineOverrides: [],
  } as never);
}

/** The same-SKU sibling lookups: inventory_items selects filtered on a null bin_location. */
const siblingReads = (stub: ReturnType<typeof makeSupabaseStub>) =>
  (stub.chainArgsAll.get('inventory_items.select') ?? []).filter((args) =>
    args.some((a) => a[0] === 'bin_location'),
  ).length;

const wrote = (stub: ReturnType<typeof makeSupabaseStub>) => stub.chainsAll.has('inventory_items.update');

describe('PoImportsService.approve: the charters an ownership change writes into and leaves', () => {
  it('refuses, before any item is changed, when one item leaves a charter the member does not work in', async () => {
    const stub = makeStub([
      { warehouse_id: WH, charter_id: TARGET },
      { warehouse_id: WH, charter_id: OWN },
    ]);
    await expect(approve(stub, 'staff')).rejects.toMatchObject({
      code: 'forbidden',
      message: CHARTER_NOT_YOURS_COPY,
    });
    expect(wrote(stub)).toBe(false);
    expect(stub.rpcCalls.some((c) => c.name === 'approve_po_import_commit')).toBe(false);
  });

  it('goes on for a member who works in every charter involved', async () => {
    const stub = makeStub([{ warehouse_id: WH, charter_id: null }]);
    await approve(stub, 'staff');
    expect(wrote(stub)).toBe(true);
  });

  it('goes on for a manager without reading any assignments', async () => {
    const stub = makeStub([]);
    await approve(stub, 'manager');
    expect(wrote(stub)).toBe(true);
    expect(stub.chainsAll.has('user_warehouse_assignments.select')).toBe(false);
  });

  it('asks a manager the sibling question once per mismatched item, as before the check existed', async () => {
    const stub = makeStub([]);
    await approve(stub, 'manager');
    // Two mismatched items, one sibling read each (the writes' own); the
    // linked-items read is the one other inventory_items select.
    expect(siblingReads(stub)).toBe(2);
  });

  it('asks a member the sibling question twice per mismatched item (once to check, once to write)', async () => {
    const stub = makeStub([{ warehouse_id: WH, charter_id: null }]);
    await approve(stub, 'staff');
    expect(siblingReads(stub)).toBe(4);
  });
});
