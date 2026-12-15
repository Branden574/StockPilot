import 'server-only';

import type { InventoryService } from '@/server/services/inventory';
import { reportDegradedRead } from '@/server/services/lib/fetch-by-ids';

/** What a row that already points at an item says of it. */
export interface ItemLabel {
  id: string;
  sku: string;
  name: string;
}

/**
 * The labels of the items existing rows point at that the page's loaded rows
 * do not hold (docket F11 piece 1). A mapping or a conversion whose item is
 * past the loaded rows used to read as the item's raw id.
 *
 * Read by id through InventoryService.lineLabelsByIds, so as the member (their
 * own client and RLS, the organization, their warehouses, a viewer's category
 * grants), any type, and an archived, rental or deleted item too: a row must
 * say what it points at. The ids come from the page's own rows. A label is a
 * convenience: a failed read names nothing and never takes the page down.
 */
export async function labelsForUnlistedItems(
  svc: Pick<InventoryService, 'lineLabelsByIds'>,
  wanted: Iterable<string | null | undefined>,
  listedIds: ReadonlySet<string>,
  tag: string,
): Promise<ItemLabel[]> {
  const ids = [...new Set([...wanted].filter((id): id is string => Boolean(id)))].filter(
    (id) => !listedIds.has(id),
  );
  if (ids.length === 0) return [];
  try {
    const rows = await svc.lineLabelsByIds(ids, { itemType: 'all' });
    return rows.map((r) => ({ id: r.id, sku: r.sku, name: r.name }));
  } catch (err) {
    reportDegradedRead(tag, err, { ids: ids.length });
    return [];
  }
}
