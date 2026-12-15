import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Rental items are lent and returned through Rentals; they are not ordered.
 * The public order link's list (the page and the photo map read the same
 * eligibility answer through readEligibleItems) leaves out an item flagged
 * rental, whatever the link's eligibility function says. Made-up data only.
 */

const { adminRef } = vi.hoisted(() => ({ adminRef: { current: null as unknown } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));

import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { forgetAllPublicCatalogs } from './lib/public-catalog-memory';
import { CATALOG_LIMIT, getPublicCatalogViewForLink, pickShownEligible } from './public-catalog';

const ORG = 'org-1';
const WH = 'wh-1';
const LINK = { id: 'link-1', organizationId: ORG, availabilityDisplay: 'exact' as const };

const rows = [
  ['atlas', 'Atlas', false],
  ['cart', 'Projector Cart', true],
  ['botany', 'Botany', false],
].map(([id, name, is_rental]) => ({
  id,
  organization_id: ORG,
  name,
  public_display_name: null,
  public_description: null,
  quantity_on_hand: 4,
  item_type: 'item',
  category_id: null,
  custom_fields: null,
  is_rental,
}));

function serve() {
  const stub = makeSupabaseStub({
    // The eligibility function does not leave rentals out.
    'rpc:public_link_eligible_items': {
      data: rows.map((r) => ({ item_id: r.id, max_qty: null })),
      error: null,
    },
    'inventory_items.select': servedLikePostgrest(rows),
    'stock_reservations.select': servedLikePostgrest([]),
    'categories.select': servedLikePostgrest([]),
    'item_images.select': servedLikePostgrest([]),
  });
  adminRef.current = stub.client;
  return stub;
}

beforeEach(() => {
  forgetAllPublicCatalogs();
  serve();
});

describe('public link list: rental items are left out', () => {
  it('the page list does not show a rental item, and the count does not include it', async () => {
    const view = await getPublicCatalogViewForLink(LINK, WH);
    expect(view.items.map((i) => i.id).sort()).toEqual(['atlas', 'botany']);
    expect(view.total).toBe(2);
  });

  it('a warm view leaves it out too and reads no item details again', async () => {
    await getPublicCatalogViewForLink(LINK, WH);
    const stub = serve();
    const view = await getPublicCatalogViewForLink(LINK, WH);
    expect(view.items.map((i) => i.id).sort()).toEqual(['atlas', 'botany']);
    expect(stub.chainsAll.get('inventory_items.select')).toBeUndefined();
  });

  it('a rental item takes none of the shown places of a long list', async () => {
    const many = Array.from({ length: CATALOG_LIMIT + 1 }, (_, n) => ({
      id: `i${String(n).padStart(4, '0')}`,
      organization_id: ORG,
      name: `Zed ${String(n).padStart(4, '0')}`,
      public_display_name: null,
      is_rental: false,
    }));
    many[0] = { ...many[0]!, name: 'Aardvark Cart', is_rental: true };
    const stub = makeSupabaseStub({
      'inventory_items.select': servedLikePostgrest(many),
    });
    const eligible = many.map((r) => ({ item_id: r.id, max_qty: null }));
    const shown = await pickShownEligible(stub.client as never, ORG, eligible);
    expect(shown).toHaveLength(CATALOG_LIMIT);
    expect(shown.map((r) => r.item_id)).not.toContain('i0000');
  });
});
