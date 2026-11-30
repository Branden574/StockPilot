import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type QueryResult } from '@/test/supabase-mock';

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./inventory', () => ({
  InventoryService: class {
    create = vi.fn(async () => ({ id: 'itm-x' }));
  },
}));
vi.mock('@/lib/po-parser', () => ({ parsePoFile: vi.fn() }));
vi.mock('@/lib/po-scan/extract', () => ({ extractPoFromMedia: vi.fn(), SCAN_MODEL_NAME: 'mock' }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { ServiceError } from './context';
import { PoImportsService } from './po-imports';

const IMPORT_ID = '11111111-1111-1111-1111-111111111111';
const WH = 'aaaaaaaa-0000-0000-0000-000000000001';
const LOC = 'bbbbbbbb-0000-0000-0000-000000000002';

function makeStub(opts: {
  parsedJson?: unknown;
  /** What the "is this number already on a live PO" lookup finds. */
  existingPo?: { id: string } | null;
  commit?: QueryResult;
}) {
  let lineSelectCall = 0;
  return makeSupabaseStub({
    'po_imports.select': {
      data: {
        id: IMPORT_ID,
        organization_id: 'org-test',
        status: 'parsed',
        warehouse_id: WH,
        parsed_json: opts.parsedJson ?? null,
      },
      error: null,
    },
    'po_import_lines.select': () => {
      lineSelectCall += 1;
      return lineSelectCall === 1
        ? {
            data: [
              {
                id: 'line-1',
                line_number: 1,
                line_type: 'inventory',
                item_id: 'itm-1',
                qty_ordered_original: 1,
                unit_cost: 10,
                line_total: 10,
              },
            ],
            error: null,
          }
        : { data: [], error: null };
    },
    'organization_modules.select': { data: { settings: {} }, error: null },
    'purchase_orders.select': { data: opts.existingPo ?? null, error: null },
    'rpc:next_po_number': { data: 'PO-2026-0052', error: null },
    'locations.select': { data: { id: LOC }, error: null },
    'rpc:approve_po_import_commit': opts.commit ?? { data: 'po-new', error: null },
  });
}

function approve(stub: ReturnType<typeof makeSupabaseStub>, extra: Record<string, unknown> = {}) {
  const svc = new PoImportsService(makeServiceContext(stub.client, { role: 'owner' }) as never);
  return svc.approve({
    poImportId: IMPORT_ID,
    vendorId: 'vendor-1',
    warehouseId: WH,
    locationId: LOC,
    lineOverrides: [],
    ...extra,
  } as never);
}

const committedNumber = (stub: ReturnType<typeof makeSupabaseStub>) =>
  (stub.rpcCalls.find((c) => c.name === 'approve_po_import_commit')?.args as { p_po_number: string })
    .p_po_number;
const drewGenerated = (stub: ReturnType<typeof makeSupabaseStub>) =>
  stub.rpcCalls.some((c) => c.name === 'next_po_number');

beforeEach(() => vi.clearAllMocks());

describe('PoImportsService.approve: the PO number', () => {
  it('keeps the number read from the scanned document, never a generated one', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123', vendorName: 'Acme' } });
    await approve(stub);
    expect(committedNumber(stub)).toBe('ABC-000123');
    expect(drewGenerated(stub)).toBe(false);
  });

  it('a number typed before the scan wins over the one the scan read', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123', enteredPoNumber: 'XYZ-777' } });
    await approve(stub);
    expect(committedNumber(stub)).toBe('XYZ-777');
  });

  it('a number typed at review wins over both', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123', enteredPoNumber: 'XYZ-777' } });
    await approve(stub, { poNumber: '  REV-5  ' });
    expect(committedNumber(stub)).toBe('REV-5');
  });

  it('draws a generated number only when nothing was scanned or typed', async () => {
    const stub = makeStub({ parsedJson: { poNumber: '   ', vendorName: 'Acme' } });
    await approve(stub);
    expect(committedNumber(stub)).toBe('PO-2026-0052');
    expect(drewGenerated(stub)).toBe(true);
  });

  it('stops with a clear message when the number is on another live purchase order', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123' }, existingPo: { id: 'po-other' } });
    const err = await approve(stub).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('conflict');
    expect((err as ServiceError).message).toContain('ABC-000123');
    expect((err as ServiceError).message).toMatch(/already on another purchase order/i);
    expect(stub.rpcCalls.some((c) => c.name === 'approve_po_import_commit')).toBe(false);
    expect(drewGenerated(stub)).toBe(false);
  });

  it('the live-order lookup ignores cancelled orders (a cancelled PO releases its number)', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123' } });
    await approve(stub);
    const chains = stub.chainsAll.get('purchase_orders.select') ?? [];
    expect(chains.length).toBeGreaterThan(0);
    const idx = chains[0]!.indexOf('neq');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(stub.chainArgsAll.get('purchase_orders.select')![0]![idx]).toEqual(['status', 'cancelled']);
  });

  it('a clash caught by the database after the check still never swaps in a generated number', async () => {
    const stub = makeStub({
      parsedJson: { poNumber: 'ABC-000123' },
      commit: {
        data: null,
        error: { message: 'duplicate key purchase_orders_org_ponumber_active_key', code: '23505' },
      },
    });
    const err = await approve(stub).catch((e: unknown) => e);
    expect((err as ServiceError).code).toBe('conflict');
    expect((err as ServiceError).message).toContain('ABC-000123');
    expect(drewGenerated(stub)).toBe(false);
  });

  it('refuses a read number longer than the PO number limit and asks for a typed one', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'X'.repeat(80) } });
    const err = await approve(stub).catch((e: unknown) => e);
    expect((err as ServiceError).code).toBe('validation_error');
    expect(stub.rpcCalls.some((c) => c.name === 'approve_po_import_commit')).toBe(false);
  });
});
