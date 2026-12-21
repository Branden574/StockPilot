import type { KeysetSort, KeysetView } from '@/lib/inventory/keyset-read';
import type { KeysetRequest } from '@/lib/inventory/keyset-request';

import type { ItemListFilters } from '../inventory';

/**
 * The list's filters for a paged read, from the validated request (or from the page's own parameters): the same
 * ItemListFilters the fixed-slice read of that list takes, so the paged read and today's read count the same
 * rows. The item type follows the view (Items: product, Books: book); the warehouse is the member's chosen
 * warehouse (null: all they may read), decided on the server.
 */
export function keysetViewFilters(
  f: KeysetRequest['filters'],
  view: KeysetView,
  sort: KeysetSort,
  warehouseId: string | null,
): ItemListFilters {
  return {
    q: f.q,
    status: f.status,
    lowStock: f.stock === 'low',
    outOfStock: f.stock === 'out',
    autoArchived: f.autoArchived === true,
    expected: f.expected === true,
    itemType: view === 'books' ? 'book' : 'product',
    warehouseId,
    categoryIds: f.categoryIds,
    locationIds: f.locationIds,
    charterIds: f.charterIds,
    rack: f.rack,
    sort,
  };
}
