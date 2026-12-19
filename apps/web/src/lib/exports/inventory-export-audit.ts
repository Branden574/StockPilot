import { audit } from '@/server/services/audit';
import type { ServiceContext } from '@/server/services/context';

/**
 * The one audit row of an items export: who exported what shape of file and
 * how many rows matched, written (and awaited) before the first byte is sent,
 * as the Book Order Totals export writes its row. Counts and choices only:
 * never a row's values, the search text or a filter's contents.
 */
export async function auditInventoryExport(
  ctx: ServiceContext,
  input: {
    format: 'csv' | 'xlsx' | 'pdf';
    scope: 'selected' | 'filtered' | 'all';
    itemType: string;
    /** Rows the view had when the export started. */
    matched: number;
    /** True when more rows matched than this format holds. */
    limitApplies: boolean;
    fieldCount: number;
  },
): Promise<void> {
  await audit(
    {
      event: 'inventory.exported',
      entityType: 'inventory',
      entityId: null,
      extra: {
        format: input.format,
        scope: input.scope,
        itemType: input.itemType,
        matched: input.matched,
        limitApplies: input.limitApplies,
        fieldCount: input.fieldCount,
      },
    },
    ctx,
  );
}
