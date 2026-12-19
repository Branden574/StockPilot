import { VendorMappingsManager } from '@/components/admin/vendor-mappings-manager';
import { PageHeader } from '@/components/patterns/page-header';
import { ADMIN_LIST_LIMIT } from '@/lib/list-limit-copy';
import { effectiveNavLabel } from '@/lib/nav-labels';
import { labelsForUnlistedItems } from '@/server/lib/item-picker-labels';
import { InventoryService } from '@/server/services/inventory';
import { SuppliersService } from '@/server/services/suppliers';
import { createClient } from '@/lib/supabase/server';
import { requireOrgContext } from '@/lib/auth/session';

// The Liquid Glass settings and administration composition (stage 4:
// pages/admin.css): every rule is scoped to this area's [data-glass-page] root
// and to glass, so Classic never matches it (glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/admin.css';

export default async function VendorMappingsPage() {
  const ctx = await requireOrgContext();
  const supabase = await createClient();

  const inventorySvc = await InventoryService.forCurrentUser();
  const [suppliers, items, mappingsRes, title] = await Promise.all([
    (await SuppliersService.forCurrentUser()).listForLookups(),
    // expected:'any' (mig 0277): vendor mappings are receiving-adjacent —
    // a vendor SKU must be mappable to an item still awaiting its first
    // receipt so the next PO upload resolves to it instead of creating a
    // duplicate.
    inventorySvc.list({ limit: 500, expected: 'any' }),
    supabase
      .from('vendor_item_mappings')
      .select(
        'id, vendor_id, item_id, vendor_item_number, vendor_product_number, auxiliary_number, vendor_description',
        { count: 'exact' },
      )
      .eq('organization_id', ctx.organizationId)
      .order('vendor_id')
      .order('id')
      // B55: an unranged read stopped at the Data API's row cap and looked
      // complete. The exact count says when there are more than are shown.
      .limit(ADMIN_LIST_LIMIT),
    // A Settings > Navigation rename of the sidebar entry reaches the heading
    // (no read of its own: the org row is cached for the request).
    effectiveNavLabel('/dashboard/admin/vendor-mappings', 'Vendor item mappings'),
  ]);

  const mappingRows = mappingsRes.data ?? [];
  const reachedLimit = (mappingsRes.count ?? 0) > mappingRows.length;

  // A mapping whose item is past the loaded rows is labelled by id, as the
  // member (docket F11 piece 1), not left as the item's raw id.
  const itemLabels = await labelsForUnlistedItems(
    inventorySvc,
    mappingRows.map((m) => m.item_id as string),
    new Set(items.items.map((i) => i.id as string)),
    'vendor_mappings.page.item_labels',
  );

  return (
    <div
      data-glass-page="admin"
      data-glass-view="vendor-mappings"
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
    >
      <PageHeader
        title={title}
        titleId="vendor-mappings-title"
        subline="Map vendor product numbers (for example, the item number on a supplier's invoice) to your internal items so future PO uploads auto-resolve."
      />
      <VendorMappingsManager
        mappings={
          mappingRows as Array<{
            id: string;
            vendor_id: string;
            item_id: string;
            vendor_item_number: string | null;
            vendor_product_number: string | null;
            auxiliary_number: string | null;
            vendor_description: string | null;
          }>
        }
        suppliers={suppliers.map((s) => ({
          id: s.id as string,
          name: s.name as string,
        }))}
        items={items.items.map((i) => ({
          id: i.id,
          sku: i.sku,
          name: i.name,
        }))}
        itemsTotal={items.total ?? items.items.length}
        itemLabels={itemLabels}
        reachedLimit={reachedLimit}
      />
    </div>
  );
}
