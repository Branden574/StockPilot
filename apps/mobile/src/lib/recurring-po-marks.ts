/**
 * The supplier and destination marks on the Recurring purchase orders list,
 * as the web's list decides and words them
 * (apps/web/src/components/po/recurring-templates-panel.tsx `supplierLabel`
 * and `destinationBlocksRuns`; the rules behind them are
 * lib/purchase-orders/unoffered-choice.ts). The words are copied character
 * for character and recurring-po-marks.test.ts fails if either side drifts.
 *
 * Rules, from what the phone reads (the template's supplier embed and one
 * read of the destinations' rows, both through the member's own access):
 * - Supplier: none held, 'No supplier'; a row with deleted_at, archived (by
 *   name when it has one); no row readable, 'Supplier unknown'; otherwise
 *   its name.
 * - Destination: only a destination that stops the daily run is marked: a
 *   row with deleted_at is deleted; a live row with no warehouse_id is not
 *   linked to a warehouse (whatever its kind, as the web's saveRefuses
 *   says). A destination the phone could not read is never guessed at.
 */

import { fetchAllRowsByIds, idReadSelect, type IdReadClient, type PageResult } from './id-batches';

export interface RecurringSupplierEmbed {
  name: string | null;
  deleted_at: string | null;
}

export interface RecurringDestinationRow {
  name: string | null;
  deleted_at: string | null;
  warehouse_id: string | null;
}

export function recurringSupplierLabel(t: {
  supplierId: string | null;
  supplier: RecurringSupplierEmbed | null;
}): string {
  if (!t.supplierId) return 'No supplier';
  const name = (t.supplier?.name ?? '').trim();
  if (t.supplier?.deleted_at) return name ? `${name} (archived)` : 'Archived supplier';
  if (t.supplier && name) return name;
  // An active supplier whose name is blank: the web says 'Unnamed supplier',
  // a word not on record for the phone, so the phone keeps its old line.
  return t.supplier ? 'No supplier' : 'Supplier unknown';
}

export function destinationBlocksRuns(
  destinationId: string | null,
  rows: Record<string, RecurringDestinationRow> | null,
): string | null {
  if (!destinationId) return null;
  const row = rows?.[destinationId];
  if (!row) return null;
  const refused = row.deleted_at ? 'deleted' : !row.warehouse_id ? 'no_warehouse' : null;
  if (!refused) return null;
  const name = (row.name ?? '').trim();
  const subject = name ? `Its destination, "${name}",` : 'Its destination';
  return refused === 'deleted'
    ? `${subject} was deleted, so it creates no purchase order. Edit it to choose another destination.`
    : `${subject} isn't linked to a warehouse, so it creates no purchase order. Edit it to choose another destination.`;
}

/**
 * The destinations the templates hold, by id, in this organization (the web
 * reads them the same way: name, deleted_at, warehouse_id). Batched; throws
 * when any batch fails, and the screen then marks no destination (a label
 * read is never a reason to fail the list).
 */
export async function readRecurringDestinations(
  client: IdReadClient,
  orgId: string,
  ids: readonly (string | null | undefined)[],
): Promise<Record<string, RecurringDestinationRow>> {
  const rows = await fetchAllRowsByIds<RecurringDestinationRow & { id: string }>(
    ids,
    (batch) => (from, to) =>
      idReadSelect(client, 'locations', 'id, name, deleted_at, warehouse_id')
        .eq('organization_id', orgId)
        .in('id', batch)
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<
        PageResult<RecurringDestinationRow & { id: string }>
      >,
  );
  const out: Record<string, RecurringDestinationRow> = {};
  for (const r of rows) out[r.id] = r;
  return out;
}
