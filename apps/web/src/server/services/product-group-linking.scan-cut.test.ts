import { describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { suggestFamilies, suggestFamiliesScanned } from './product-group-linking';

vi.mock('./audit', () => ({ audit: vi.fn(), auditMany: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => null }));

/**
 * Suggested families are worked out from the first 1,000 ungrouped items by
 * name (the most one read is answered). `scanCut` is true only when more
 * ungrouped items exist than that: exactly 1,000 is not cut, 1,001 is. What is
 * suggested does not depend on the probe.
 */

/** n ungrouped items: names sort in index order; the first `pairs` pairs are
 *  two-member size runs, the rest are lone items. */
function items(n: number, pairs: number, category: string | null = null) {
  return Array.from({ length: n }, (_, i) => {
    const pair = i < pairs * 2;
    const base = pair
      ? `Aaa${String.fromCharCode(97 + Math.floor(i / 2))} Tee`
      : `Solo ${String(i).padStart(5, '0')}`;
    return {
      id: `i-${i}`,
      name: pair ? `${base} - ${i % 2 === 0 ? 'L' : 'XL'}` : base,
      sku: `S-${i}`,
      quantity_on_hand: 1,
      category_id: category,
      warehouse_id: null,
      unit_of_measure: null,
      tracking_type: null,
      group_id: null,
      deleted_at: null,
      status: 'active',
      is_rental: false,
      item_type: 'product',
      awaiting_first_receipt: false,
      organization_id: 'org-1',
    };
  });
}

function run(n: number, pairs = 2) {
  const stub = makeSupabaseStub({ 'inventory_items.select': servedLikePostgrest(items(n, pairs)) });
  return suggestFamiliesScanned({ supabase: stub.client, organizationId: 'org-1' });
}

describe('suggestFamiliesScanned', () => {
  it('999 ungrouped items: not cut', async () => {
    expect((await run(999)).scanCut).toBe(false);
  });

  it('exactly 1,000 ungrouped items: not cut', async () => {
    const out = await run(1000);
    expect(out.scanCut).toBe(false);
    expect(out.suggestions).toHaveLength(2);
  });

  it('1,001 ungrouped items: cut', async () => {
    expect((await run(1001)).scanCut).toBe(true);
  });

  it('a size run past the 1,000th item is not suggested, cut or not (suggestions unchanged)', async () => {
    // 1,001 rows: the last two sorted rows would form a family but the second
    // is the 1,001st and is never read.
    const rows = [
      ...items(999, 0),
      { ...items(1, 0)[0]!, id: 'z-1', name: 'Zed Tee - L' },
      { ...items(1, 0)[0]!, id: 'z-2', name: 'Zed Tee - XL' },
    ];
    const stub = makeSupabaseStub({ 'inventory_items.select': servedLikePostgrest(rows) });
    const out = await suggestFamiliesScanned({ supabase: stub.client, organizationId: 'org-1' });
    expect(out.scanCut).toBe(true);
    expect(out.suggestions).toHaveLength(0);
  });

  it('suggestFamilies returns the same suggestions as before, a plain array', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': servedLikePostgrest(items(1001, 3)),
    });
    const out = await suggestFamilies({ supabase: stub.client, organizationId: 'org-1' });
    expect(out).toHaveLength(3);
  });

  it('the probe carries the same filters as the scan', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': servedLikePostgrest(items(1001, 0, 'cat-1')),
    });
    await suggestFamiliesScanned(
      { supabase: stub.client, organizationId: 'org-1' },
      { categoryId: 'cat-1' },
    );
    const all = stub.chainArgsAll.get('inventory_items.select') ?? [];
    const methods = stub.chainsAll.get('inventory_items.select') ?? [];
    expect(methods).toHaveLength(2);
    for (let k = 0; k < 2; k++) {
      const calls = methods[k]!.map((m, i) => [m, ...(all[k]![i] ?? [])]);
      expect(calls).toContainEqual(['eq', 'category_id', 'cat-1']);
      expect(calls).toContainEqual(['is', 'group_id', null]);
    }
  });
});
