import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

/**
 * A purchase order shows, prints and edits EVERY line.
 *
 * The data API answers at most 1,000 rows to one read (max_rows, supabase/
 * config.toml). get() asked once and ignored the read's error, so a purchase
 * order of 1,001 or more lines came back with 1,000 of them: the detail page,
 * the PDF and the edit page worked from that list, and saving the edit page
 * rewrote the draft from it (save_purchase_order_draft replaces every line),
 * deleting the rest with no word.
 *
 * The stub answers like the data API (servedLikePostgrest: the query's own
 * filters and order, every answer capped at 1,000 rows).
 */

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: [],
    writableIds: [],
    hasAllAccess: true,
    primaryWarehouseId: null,
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('./item-images', () => ({
  ItemImagesService: class {
    async primaryImagesWithThumbsForItems() {
      return new Map();
    }
  },
}));
vi.mock('./inventory', () => ({ InventoryService: class {} }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { PurchaseOrdersService } from './purchase-orders';

const PO_ID = '11111111-1111-4111-8111-111111111111';

/** Made-up lines with unique, ordered uuid ids; line n totals 3. */
function makeLines(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    purchase_order_id: PO_ID,
    organization_id: 'org-test',
    item_id: null,
    quantity_ordered: 3,
    quantity_received: 0,
    unit_cost: 1,
    line_total: 3,
  }));
}

type Answer = (call: MockCall) => { data: unknown; error: { message: string } | null };

function makeStub(lineCount: number, wrap?: (served: Answer) => Answer) {
  // Stored in reverse so only an explicit order gives a stable, complete read.
  const served = servedLikePostgrest(makeLines(lineCount).reverse()) as Answer;
  const lineReads: MockCall[] = [];
  const answer: Answer = (call) => {
    lineReads.push(call);
    return (wrap ? wrap(served) : served)(call);
  };
  const stub = makeSupabaseStub({
    'purchase_orders.select': { data: { id: PO_ID, status: 'draft', destination: null }, error: null },
    'purchase_order_items.select': answer,
  });
  const svc = new (PurchaseOrdersService as unknown as new (ctx: unknown) => PurchaseOrdersService)(
    makeServiceContext(stub.client, { organizationId: 'org-test', role: 'admin' }),
  );
  return { svc, lineReads };
}

const SIZES = [0, 1, 999, 1000, 1001, 2000, 2001];

beforeEach(() => vi.clearAllMocks());

describe('PurchaseOrdersService.get() reads every line', () => {
  for (const n of SIZES) {
    it(`returns all ${n} lines, each once`, async () => {
      const { svc } = makeStub(n);
      const { lines } = await svc.get(PO_ID);
      expect(lines).toHaveLength(n);
      expect(new Set(lines.map((l) => l.id)).size).toBe(n);
    });
  }

  it('reads a small order with one request, as before', async () => {
    const { svc, lineReads } = makeStub(999);
    await svc.get(PO_ID);
    expect(lineReads).toHaveLength(1);
  });

  it('pages a large order by id: each later page starts after the last id seen', async () => {
    const { svc, lineReads } = makeStub(2001);
    await svc.get(PO_ID);
    // the first read (unordered, as before) came back full, so the order is read again by id
    const paged = lineReads.filter((c) => c.methods.includes('order'));
    expect(paged).toHaveLength(3);
    const afterIds = paged.map((c) => {
      const i = c.methods.indexOf('gt');
      return i === -1 ? null : c.args[i];
    });
    expect(afterIds).toEqual([
      null,
      ['id', '00000000-0000-4000-8000-000000001000'],
      ['id', '00000000-0000-4000-8000-000000002000'],
    ]);
    for (const c of paged) expect(c.args[c.methods.indexOf('order')]?.[0]).toBe('id');
  });

  it('shows the lines the header subtotal counts: the shown total is the whole total', async () => {
    const { svc } = makeStub(1203);
    const { lines } = await svc.get(PO_ID);
    expect(lines.reduce((s, l) => s + Number(l.line_total), 0)).toBe(1203 * 3);
  });

  it('fails when the read of the lines fails, never a short list shown as whole', async () => {
    const { svc } = makeStub(10, () => () => ({ data: null, error: { message: 'canceling statement due to statement timeout' } }));
    await expect(svc.get(PO_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('fails on an error even when the answer also carries rows', async () => {
    const { svc } = makeStub(10, (served) => (call) => ({
      ...served(call),
      error: { message: 'canceling statement due to statement timeout' },
    }));
    await expect(svc.get(PO_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('fails when the read answers no list and no error', async () => {
    const { svc } = makeStub(10, () => () => ({ data: null, error: null }));
    await expect(svc.get(PO_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('fails the whole read when a later page fails', async () => {
    const { svc } = makeStub(2001, (served) => (call) =>
      call.methods.includes('gt')
        ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
        : served(call),
    );
    await expect(svc.get(PO_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('fails the whole read when a later page is not a list', async () => {
    const { svc } = makeStub(2001, (served) => (call) =>
      call.methods.includes('gt') ? { data: null, error: null } : served(call),
    );
    await expect(svc.get(PO_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('a change to the header does not depend on the lines', () => {
  it('saves notes on a purchase order whose lines cannot be read', async () => {
    const stub = makeSupabaseStub({
      'purchase_orders.select': { data: { id: PO_ID, status: 'draft', notes: null, destination: null }, error: null },
      'purchase_orders.update': { data: { id: PO_ID }, error: null },
      'purchase_order_items.select': { data: null, error: { message: 'canceling statement due to statement timeout' } },
    });
    const svc = new (PurchaseOrdersService as unknown as new (ctx: unknown) => PurchaseOrdersService)(
      makeServiceContext(stub.client, { organizationId: 'org-test', role: 'admin' }),
    );
    await expect(svc.updateNotes(PO_ID, 'call the vendor')).resolves.toEqual({ id: PO_ID });
    expect(stub.chainsAll.get('purchase_order_items.select')).toBeUndefined();
  });
});
