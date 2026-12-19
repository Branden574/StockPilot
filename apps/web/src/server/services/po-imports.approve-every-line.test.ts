import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

/**
 * An import's lines are read in full before an approval decides anything.
 *
 * The data API answers at most 1,000 rows to one read (max_rows, supabase/
 * config.toml). get() used to ask once, so an import of 1,001 or more lines
 * came back with its first 1,000, and approve() handed only those to
 * approve_po_import_commit, which writes exactly the lines it is given: the
 * purchase order carried 1,000 lines and a total short by the rest, and nobody
 * was told. The review page and the export read the same cut list.
 *
 * The stub answers like the data API (servedLikePostgrest: it applies the
 * query's own filters and order and caps every answer at 1,000), so a read
 * that forgets to page gets 1,000 rows and fails here.
 */

const { mockAudit } = vi.hoisted(() => ({ mockAudit: vi.fn(async () => {}) }));
vi.mock('./audit', () => ({ audit: mockAudit }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { PoImportsService } from './po-imports';

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const VENDOR_ID = '33333333-3333-4333-8333-333333333333';
const WH = '44444444-4444-4444-8444-444444444444';
const LOC = '55555555-5555-4555-8555-555555555555';

/** Made-up lines: line n costs 4 and totals 12 (3 each), mapped to its own item. */
function makeLines(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    id: `line-${i + 1}`,
    po_import_id: IMPORT_ID,
    line_number: i + 1,
    line_type: 'inventory',
    description: `Widget ${i + 1}`,
    qty_ordered_original: 3,
    unit_cost: 4,
    line_total: 12,
    item_id: `itm-${i + 1}`,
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
  }));
}

type LineAnswer = (call: MockCall) => { data: unknown; error: { message: string } | null };

function makeStub(lineCount: number, answer?: (served: LineAnswer) => LineAnswer) {
  // Shuffled storage order: only an explicit order by line_number gives file order.
  const rows = makeLines(lineCount).reverse();
  const served = servedLikePostgrest(rows) as LineAnswer;
  const lineReads: MockCall[] = [];
  const lineAnswer: LineAnswer = (call) => {
    lineReads.push(call);
    return (answer ? answer(served) : served)(call);
  };
  const stub = makeSupabaseStub({
    'po_imports.select': {
      data: {
        id: IMPORT_ID,
        organization_id: 'org-test',
        status: 'parsed',
        warehouse_id: WH,
        approved_po_id: null,
        parsed_json: null,
      },
      error: null,
    },
    'po_import_lines.select': lineAnswer,
    'locations.select': { data: { id: LOC }, error: null },
    'organization_modules.select': { data: { settings: {} }, error: null },
    'rpc:next_po_number': { data: 'PO-500', error: null },
    'rpc:approve_po_import_commit': { data: 'po-1', error: null },
    'inventory_items.update': { data: null, error: null },
  });
  const svc = new (PoImportsService as unknown as new (ctx: unknown) => PoImportsService)(
    makeServiceContext(stub.client, {
      organizationId: 'org-test',
      role: 'admin',
      enabledModules: new Set<ModuleId>(['inventory', 'po_imports']),
    }),
  );
  return { svc, stub, lineReads };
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
const committedLineIds = (stub: ReturnType<typeof makeSupabaseStub>) =>
  (commitCalls(stub)[0]?.args as { p_lines: Array<{ line_id: string }> }).p_lines.map(
    (l) => l.line_id,
  );
const approvalAudit = () =>
  mockAudit.mock.calls
    .map((c) => (c as unknown as [{ event?: string; after?: Record<string, unknown> }])[0])
    .find((c) => c?.event === 'po_import.approved');

const SIZES = [1, 999, 1000, 1001, 2000, 2001];

beforeEach(() => {
  mockAudit.mockClear();
});

describe('get() reads every line of the import', () => {
  for (const n of SIZES) {
    it(`returns all ${n} lines, once each, in line_number order`, async () => {
      const { svc } = makeStub(n);
      const { lines } = await svc.get(IMPORT_ID);
      expect(lines).toHaveLength(n);
      expect(lines.map((l) => l.line_number)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    });
  }

  it('pages by line_number: each later page starts after the last line seen', async () => {
    const { svc, lineReads } = makeStub(2001);
    await svc.get(IMPORT_ID);
    expect(lineReads).toHaveLength(3);
    const after = lineReads.map((c) => {
      const i = c.methods.indexOf('gt');
      return i === -1 ? null : c.args[i];
    });
    expect(after).toEqual([null, ['line_number', 1000], ['line_number', 2000]]);
    for (const c of lineReads) {
      const o = c.methods.indexOf('order');
      expect(c.args[o]?.[0]).toBe('line_number');
    }
  });

  it('fails the whole read when a later page fails, never a partial list', async () => {
    const { svc } = makeStub(2001, (served) => (call) =>
      call.methods.includes('gt')
        ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
        : served(call),
    );
    await expect(svc.get(IMPORT_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('fails the whole read when a later page is not a list and carries no error', async () => {
    const { svc } = makeStub(2001, (served) => (call) =>
      call.methods.includes('gt') ? { data: null, error: null } : served(call),
    );
    await expect(svc.get(IMPORT_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('approve() checks and writes every line', () => {
  for (const n of SIZES) {
    it(`hands all ${n} lines to the commit and reports ${n}`, async () => {
      const { svc, stub } = makeStub(n);
      await expect(svc.approve(APPROVE_INPUT as never)).resolves.toEqual({ poId: 'po-1' });
      expect(commitCalls(stub)).toHaveLength(1);
      const ids = committedLineIds(stub);
      expect(ids).toEqual(Array.from({ length: n }, (_, i) => `line-${i + 1}`));
      const audited = approvalAudit();
      expect(audited?.after?.lineCount).toBe(n);
      expect(audited?.after?.total).toBe(n * 12);
    });
  }

  it('refuses a line past the first page that has no mapped item', async () => {
    const { svc, stub } = makeStub(1500, (served) => (call) => {
      const res = served(call);
      const rows = (res.data as Array<Record<string, unknown>> | null) ?? [];
      return {
        ...res,
        data: rows.map((r) => (r.line_number === 1203 ? { ...r, item_id: null } : r)),
      };
    });
    await expect(svc.approve(APPROVE_INPUT as never)).rejects.toMatchObject({
      code: 'validation_error',
      message: expect.stringContaining('Line 1203 has no mapped item'),
    });
    expect(commitCalls(stub)).toHaveLength(0);
  });

  it('writes nothing when the second page of lines fails', async () => {
    const { svc, stub } = makeStub(1203, (served) => (call) =>
      call.methods.includes('gt')
        ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
        : served(call),
    );
    await expect(svc.approve(APPROVE_INPUT as never)).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(commitCalls(stub)).toHaveLength(0);
    expect(stub.rpcCalls.filter((c) => c.name === 'next_po_number')).toHaveLength(0);
    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
    expect(stub.chainsAll.get('po_import_lines.update')).toBeUndefined();
    expect(stub.chainsAll.get('po_imports.update')).toBeUndefined();
    expect(approvalAudit()).toBeUndefined();
  });
});
