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
  /** Numbers a live purchase order holds: the lookup answers by the number it asks for. */
  liveNumbers?: string[];
  rpcNext?: string;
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
    'purchase_orders.select': (call: { methods: string[]; args: unknown[][] }) => {
      if (!opts.liveNumbers) return { data: opts.existingPo ?? null, error: null };
      const i = call.methods.findIndex((m, k) => m === 'eq' && call.args[k]?.[0] === 'po_number');
      const asked = i >= 0 ? (call.args[i]![1] as string) : null;
      return { data: asked && opts.liveNumbers.includes(asked) ? { id: 'po-other' } : null, error: null };
    },
    'rpc:next_po_number': { data: opts.rpcNext ?? 'PO-2026-0052', error: null },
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

  it('a scanned number that fails the check counts as nothing read: a generated one is used', async () => {
    for (const bad of ['X'.repeat(80), 'ABC\u200B-1']) {
      const stub = makeStub({ parsedJson: { poNumber: bad } });
      await approve(stub);
      expect(committedNumber(stub)).toBe('PO-2026-0052');
    }
  });

  it('normalizes the scanned number (trim, inner whitespace to one space)', async () => {
    const stub = makeStub({ parsedJson: { poNumber: '  ABC-1 \n  2 ' } });
    await approve(stub);
    expect(committedNumber(stub)).toBe('ABC-1 2');
  });

  it('refuses a number typed at review that fails the check, with a plain message and no commit', async () => {
    for (const [bad, re] of [['X'.repeat(65), /at most 64/], ['A\u200BB', /hidden/]] as const) {
      const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123' } });
      const err = await approve(stub, { poNumber: bad }).catch((e: unknown) => e);
      expect((err as ServiceError).code).toBe('validation_error');
      expect((err as ServiceError).message).toMatch(re);
      expect(stub.rpcCalls.some((c) => c.name === 'approve_po_import_commit')).toBe(false);
    }
  });

  it('ignores a stored typed number that fails the check', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123', enteredPoNumber: 'A\u200BB' } });
    await approve(stub);
    expect(committedNumber(stub)).toBe('ABC-000123');
  });
});

describe('the review box: left out versus cleared', () => {
  const parsed = { poNumber: 'ABC-000123', enteredPoNumber: 'XYZ-777' };

  it('LEFT OUT (an older phone) keeps the stored typed-or-scanned number', async () => {
    const stub = makeStub({ parsedJson: parsed });
    await approve(stub);
    expect(committedNumber(stub)).toBe('XYZ-777');
    expect(drewGenerated(stub)).toBe(false);
  });

  it('null is the same as left out', async () => {
    const stub = makeStub({ parsedJson: parsed });
    await approve(stub, { poNumber: null });
    expect(committedNumber(stub)).toBe('XYZ-777');
  });

  it('an explicit empty string means: generate a number', async () => {
    for (const blank of ['', '   ']) {
      const stub = makeStub({ parsedJson: parsed });
      await approve(stub, { poNumber: blank });
      expect(committedNumber(stub)).toBe('PO-2026-0052');
      expect(drewGenerated(stub)).toBe(true);
    }
  });

  it('clearing the box gets past a clash by generating', async () => {
    const stub = makeStub({ parsedJson: parsed, liveNumbers: ['XYZ-777'] });
    await approve(stub, { poNumber: '' });
    expect(committedNumber(stub)).toBe('PO-2026-0052');
  });
});

describe('the clash check', () => {
  it('looks only inside the importing organization, and skips cancelled orders', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123' } });
    await approve(stub);
    const chain = stub.chainsAll.get('purchase_orders.select')![0]!;
    const args = stub.chainArgsAll.get('purchase_orders.select')![0]!;
    const eqs = chain.map((m, i) => [m, args[i]] as const).filter(([m]) => m === 'eq').map(([, a]) => a);
    expect(eqs).toContainEqual(['organization_id', 'org-test']);
    expect(eqs).toContainEqual(['po_number', 'ABC-000123']);
  });

  it('the message names the number and works without a box on the screen', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'ABC-000123' }, existingPo: { id: 'po-other' } });
    const err = (await approve(stub).catch((e: unknown) => e)) as ServiceError;
    expect(err.message).toContain('ABC-000123');
    expect(err.message).toMatch(/change the PO number on this import, or cancel the other purchase order/i);
    expect(err.message).not.toMatch(/box/i);
  });
});

describe('a generated number steps past live ones', () => {
  it('takes the next free PO-<year>-<n> when the count lands on a live document number', async () => {
    const stub = makeStub({
      parsedJson: { poNumber: '' },
      rpcNext: 'PO-2026-0060',
      liveNumbers: ['PO-2026-0060', 'PO-2026-0061'],
    });
    await approve(stub);
    expect(committedNumber(stub)).toBe('PO-2026-0062');
  });

  it('gives up after 50 tries and lets the unique index decide', async () => {
    const live = Array.from({ length: 60 }, (_, i) => `PO-2026-${String(60 + i).padStart(4, '0')}`);
    const stub = makeStub({ parsedJson: null, rpcNext: 'PO-2026-0060', liveNumbers: live });
    await approve(stub);
    expect(committedNumber(stub)).toBe('PO-2026-0109');
    expect(stub.chainsAll.get('purchase_orders.select')!.length).toBe(50);
  });

  it('never steps a scanned or typed number', async () => {
    const stub = makeStub({ parsedJson: { poNumber: 'PO-2026-0060' }, rpcNext: 'PO-2026-0060', liveNumbers: ['PO-2026-0060'] });
    const err = await approve(stub).catch((e: unknown) => e);
    expect((err as ServiceError).code).toBe('conflict');
  });
});
