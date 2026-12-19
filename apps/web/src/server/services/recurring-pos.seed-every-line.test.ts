import { describe, expect, it, vi } from 'vitest';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

/**
 * "Make recurring" seeds a template from a purchase order's lines. It read
 * them with one select the data API cuts at 1,000 rows (max_rows), so a
 * purchase order of 1,001 or more lines seeded a template of its first 1,000,
 * and the person saved it as if it were the whole order.
 */

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }));

import { RecurringPoTemplatesService } from './recurring-pos';

const PO_ID = '11111111-1111-4111-8111-111111111111';
const lines = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    purchase_order_id: PO_ID,
    item_id: `item-${i + 1}`,
    quantity_ordered: 2,
    unit_cost: 1.5,
  }));

type Answer = (call: MockCall) => { data: unknown; error: { message: string } | null };

function build(n: number, wrap?: (served: Answer) => Answer) {
  const served = servedLikePostgrest(lines(n).reverse()) as Answer;
  const stub = makeSupabaseStub({
    'purchase_orders.select': {
      data: { id: PO_ID, organization_id: 'org-test', supplier_id: null, destination_location_id: null },
      error: null,
    },
    'purchase_order_items.select': wrap ? wrap(served) : served,
    'inventory_items.select': { data: [], error: null },
  });
  const svc = new (RecurringPoTemplatesService as unknown as new (ctx: unknown) => RecurringPoTemplatesService)(
    makeServiceContext(stub.client, { organizationId: 'org-test', role: 'admin' }),
  );
  return svc;
}

describe('seedFromPo reads every line of the purchase order', () => {
  for (const n of [1, 999, 1000, 1001, 2001]) {
    it(`seeds all ${n} lines`, async () => {
      const r = await build(n).seedFromPo(PO_ID);
      expect(r.lineItems.length + r.linesLeftOff).toBe(n);
    });
  }

  it('fails when a later page fails', async () => {
    const svc = build(2001, (served) => (call) =>
      call.methods.includes('gt') ? { data: null, error: { message: 'statement timeout' } } : served(call),
    );
    await expect(svc.seedFromPo(PO_ID)).rejects.toMatchObject({ code: 'internal_error' });
  });
});
