import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { ItemForm } from '@/components/inventory/item-form';
import { WarehouseBlockedPage } from '@/components/inventory/warehouse-blocked-page';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { isAccessCheckFailed } from '@/lib/auth/access-check-failed';
import {
  forcedWarehouseForPage,
  WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE,
} from '@/lib/auth/page-warehouse';
import { safeReturnPath } from '@/lib/safe-return-path';
import { requireOrgContext } from '@/lib/auth/session';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { moduleAnswer } from '@/lib/modules/module-state';
import { createClient } from '@/lib/supabase/server';
import { notFoundUnlessUuid } from '@/server/lib/path-id';
import {
  loadItemFormSizeScales,
  storedSizeSystem,
  toItemFormCategory,
} from '@/server/loaders/item-form-sports';
import { CategoriesService } from '@/server/services/categories';
import { ChartersService } from '@/server/services/charters';
import { ServiceError } from '@/server/services/context';
import { CustomFieldsService } from '@/server/services/custom-fields';
import { readCharterLabels } from '@/server/services/lib/unoffered-choices';
import { InventoryService } from '@/server/services/inventory';
import { ItemGroupingService } from '@/server/services/item-grouping';
import { LocationsService } from '@/server/services/locations';
import { SuppliersService } from '@/server/services/suppliers';
import { TagsService } from '@/server/services/tags';
import { WarehousesService } from '@/server/services/warehouses';
import { WarehouseChartersService } from '@/server/services/warehouse-charters';

import { can, resolveTerminology } from '@stockpilot/core';

// A tab title of its own (CONFLICTS D16): a fixed word, as the record pages
// have, so the title costs no read of its own.
export const metadata: Metadata = { title: 'Edit book' };

/** The page area (DESIGN-SPEC 4 and 5.3), the same box every redesigned page
 *  draws; a form keeps to a reading width inside it. */
const PAGE = 'mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7';
const FORM_WIDTH = 'w-full max-w-[960px]';

/**
 * Book edit form. Mirrors /dashboard/inventory/[id]/edit but tells
 * ItemForm to render in book mode — the form then shows the
 * book-specific fields (ISBN-as-barcode label, grade, rack number,
 * rack row, crate color, crate number, author) instead of the
 * generic product field set.
 *
 * Books are stored in the same `inventory_items` table as products,
 * just with `item_type='book'`. The InventoryService lookup is
 * identical between the two tabs — only the form variant differs.
 */
export default async function EditBookPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ return?: string }>;
}) {
  const { id } = await params;
  // A malformed id (a mistyped or cut-off link) is Page not found before
  // anything is read with it, and before the items:update redirect (B63).
  notFoundUnlessUuid(id);
  const { return: returnParam } = await searchParams;
  const ctx = await requireOrgContext();
  // The page asks what the item page asks (items:read) before items:update:
  // the form loads the item, so a member who may not read items gets neither.
  if (!can(ctx, 'items:read')) redirect('/dashboard');
  if (!can(ctx, 'items:update')) {
    redirect(`/dashboard/inventory/${id}`);
  }
  const supabase = await createClient();

  const [
    inventorySvc,
    categoriesSvc,
    locationsSvc,
    suppliersSvc,
    tagsSvc,
    warehousesSvc,
    chartersSvc,
    whChartersSvc,
    customFieldsSvc,
    forcedAnswer,
    orgRow,
  ] = await Promise.all([
    InventoryService.forCurrentUser(),
    CategoriesService.forCurrentUser(),
    LocationsService.forCurrentUser(),
    SuppliersService.forCurrentUser(),
    TagsService.forCurrentUser(),
    WarehousesService.forCurrentUser(),
    ChartersService.forCurrentUser(),
    WarehouseChartersService.forCurrentUser(),
    CustomFieldsService.forCurrentUser(),
    forcedWarehouseForPage(),
    supabase
      .from('organizations')
      .select('terminology')
      .eq('id', ctx.organizationId)
      .maybeSingle(),
  ]);
  // A staff member with no warehouse, or one whose access could not be read,
  // sees why instead of the form (forcedWarehouseForPage); the writes behind
  // the form keep forcedWarehouseId's refusal.
  if (forcedAnswer.blocked) {
    return (
      <WarehouseBlockedPage
        className={PAGE}
        title="Edit book"
        back={
          <PageHeaderBackLink href={safeReturnPath(returnParam) ?? `/dashboard/books/${id}`}>
            ← Back to book
          </PageHeaderBackLink>
        }
        reason={forcedAnswer.reason}
        message={forcedAnswer.message}
      />
    );
  }
  const forced = forcedAnswer.forced;

  let item;
  try {
    item = await inventorySvc.get(id);
  } catch (e) {
    if (e instanceof ServiceError && e.code === 'not_found') notFound();
    // The member's own warehouse access could not be read (B96): say so, with
    // the way back, instead of "Page not found".
    if (isAccessCheckFailed(e)) {
      return (
        <WarehouseBlockedPage
          className={PAGE}
          title="Edit book"
          back={
            <PageHeaderBackLink href={safeReturnPath(returnParam) ?? `/dashboard/books/${id}`}>
              ← Back to book
            </PageHeaderBackLink>
          }
          reason="unreadable"
          message={WAREHOUSE_CHECK_FAILED_PAGE_MESSAGE}
        />
      );
    }
    throw e;
  }

  // Ungroup (0399): how many OTHER records the editor can see share this
  // record's SKU, for the form's banner (saving a shared field changes them
  // all). Its own read, off the critical path; a failed read says nothing.
  const skuSiblingsRead = ItemGroupingService.forCurrentUser()
    .then((svc) => svc.countSkuSiblings(id, (item.sku as string | null) ?? null))
    .catch(() => null);

  const [
    categories,
    locations,
    suppliers,
    tags,
    itemTags,
    warehouses,
    charters,
    warehouseChartersRead,
    customFieldDefs,
    { sizeScales, sizeScaleSystems },
  ] = await Promise.all([
    categoriesSvc.list(),
    locationsSvc.list({ sitesOnly: true }),
    suppliersSvc.listForLookups(),
    tagsSvc.list(),
    tagsSvc.listForItem(id),
    warehousesSvc.listNames(),
    chartersSvc.list(),
    whChartersSvc.listPairsMayPick({
      // The record's own link stays, so its stored charter stays visible.
      keep: {
        warehouseId: (item.warehouse_id as string | null) ?? null,
        charterId: (item.charter_id as string | null) ?? null,
      },
    }),
    customFieldsSvc.listDefinitions('item'),
    // B27: the same facts as Edit item, for the boxes a Sports category asks for.
    loadItemFormSizeScales(supabase),
  ]);

  const { pairs: warehouseCharters, capped: warehouseChartersCapped } = warehouseChartersRead;

  // The record's own charter when the active list lacks it (an archived or
  // inactive charter keeps its links and the records that carry it): its name
  // and status, so the form names it '(archived)' instead of showing its id
  // (S44). Read only then; a failed read is reported and the form says
  // "This record's charter". A label: the form keeps the charter either way.
  const ownCharterId = (item.charter_id as string | null) ?? null;
  const recordCharterRead =
    ownCharterId && !charters.some((c) => c.id === ownCharterId)
      ? readCharterLabels(
          (ids) => chartersSvc.namesByIds(ids),
          [ownCharterId],
          'books.edit.record_charter',
        ).then((rows) => rows[0] ?? null)
      : Promise.resolve(null);

  // moduleAnswer: a state that could not be read is this page's error state
  // with Try again, never a form drawn as if the module were off.
  const lotSerialEnabled = moduleAnswer(await checkModuleAccess('lot_serial'));
  const sportsEnabled = moduleAnswer(await checkModuleAccess('sports'));
  const skuSiblings = await skuSiblingsRead;
  const recordCharter = await recordCharterRead;

  const terminology = resolveTerminology(
    (orgRow.data?.terminology as Partial<{
      charter_singular: string;
      warehouse_singular: string;
    }> | null) ?? null,
  );

  // Mirror of /dashboard/inventory/[id]/edit/page.tsx — see that file
  // for the rationale on why `backHref` always resolves to a non-empty
  // value and what that means for ItemForm's post-save behavior.
  const backHref = safeReturnPath(returnParam) ?? `/dashboard/books/${id}`;

  return (
    <div className={PAGE}>
      <PageHeader
        className={FORM_WIDTH}
        back={<PageHeaderBackLink href={backHref}>← Back to book</PageHeaderBackLink>}
        title="Edit book"
      />
      {/* One form card at a reading width (the shared form pattern), titled
          with the record's name. */}
      <section
        aria-labelledby="edit-record-name"
        className={`border-border bg-card text-card-foreground rounded-lg border ${FORM_WIDTH}`}
      >
        <div className="border-border border-b px-[18px] py-3.5">
          <h2
            id="edit-record-name"
            className="text-[13.5px] font-medium leading-5 [overflow-wrap:anywhere]"
          >
            {item.name as string}
          </h2>
        </div>
        <div className="p-[18px]">
          <ItemForm
            // itemType=book at the top level guarantees the form
            // renders in book mode even if defaults.itemType is
            // somehow stale or missing — belt-and-suspenders.
            itemType="book"
            defaults={{
              id,
              name: item.name as string,
              sku: item.sku as string,
              barcode: (item.barcode as string | null) ?? '',
              description: (item.description as string | null) ?? '',
              categoryId: (item.category_id as string | null) ?? null,
              supplierId: (item.supplier_id as string | null) ?? null,
              primaryLocationId: (item.primary_location_id as string | null) ?? null,
              warehouseId: (item.warehouse_id as string | null) ?? null,
              charterId: (item.charter_id as string | null) ?? null,
              unitCost: item.unit_cost as number,
              retailPrice: item.retail_price as number,
              quantityOnHand: item.quantity_on_hand as number,
              reorderPoint: item.reorder_point as number,
              reorderQuantity: item.reorder_quantity as number,
              unitOfMeasure: item.unit_of_measure as string,
              binLocation: (item.bin_location as string | null) ?? '',
              trackingType:
                ((item.tracking_type as
                  | 'none'
                  | 'lot'
                  | 'serial'
                  | 'serial_optional'
                  | null
                  | undefined) ?? 'none') as 'none' | 'lot' | 'serial' | 'serial_optional',
              shelfLifeDays: (item.shelf_life_days as number | null | undefined) ?? null,
              expiryPolicy:
                ((item.expiry_policy as 'none' | 'warn' | 'block' | null | undefined) ?? 'warn') as
                  | 'none'
                  | 'warn'
                  | 'block',
              status: item.status as 'active' | 'archived' | 'discontinued',
              customFields: (item.custom_fields as Record<string, unknown>) ?? {},
              // The row's own variant values (B27), as on Edit item: shown when
              // the row carries them or its Sports category asks for them.
              variantSize: (item as { variant_size?: string | null }).variant_size ?? '',
              variantSizeSystem: storedSizeSystem(
                (item as { variant_size_system?: string | null }).variant_size_system,
              ),
              jerseyNumber: (item as { jersey_number?: string | null }).jersey_number ?? '',
              itemType: 'book',
            }}
            categories={categories.map(toItemFormCategory)}
            sizeScales={sizeScales}
            sizeScaleSystems={sizeScaleSystems}
            sportsEnabled={sportsEnabled}
            locations={locations.map((l) => ({ id: l.id as string, name: l.name as string }))}
            suppliers={suppliers.map((s) => ({ id: s.id as string, name: s.name as string }))}
            tags={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
            initialTagIds={itemTags.map((t) => t.id)}
            warehouses={warehouses.map((w) => ({ id: w.id, name: w.name }))}
            charters={charters.map((c) => ({ id: c.id, name: c.name }))}
            recordCharter={recordCharter}
            warehouseCharters={warehouseCharters}
            // listPairs stops at LOOKUP_ROW_CEILING links (B47): at that many,
            // a pair missing from the list may exist, so the form keeps the
            // record's charter on a warehouse change and the save checks it.
            warehouseChartersCapped={warehouseChartersCapped}
            forcedWarehouseId={forced}
            warehouseLabel={terminology.warehouse_singular}
            charterLabel={terminology.charter_singular}
            returnHref={backHref}
            customFieldDefs={customFieldDefs}
            lotSerialEnabled={lotSerialEnabled}
            canManagePublicVisibility={can(ctx, 'public_links:manage')}
            sharedSkuOthers={skuSiblings ?? 0}
            sharedSkuKeeps={
              (item as { is_bundle?: boolean | null }).is_bundle === true
                ? 'kit'
                : (item as { group_id?: string | null }).group_id != null
                  ? 'family'
                  : null
            }
            itemPageHref={`/dashboard/books/${id}`}
            initialPublicVisibility={
              ((item as { public_visibility?: string | null }).public_visibility ??
                'internal_only') as 'internal_only' | 'public' | 'hidden'
            }
            initialPublicDisplayName={
              (item as { public_display_name?: string | null }).public_display_name ?? null
            }
            initialPublicDescription={
              (item as { public_description?: string | null }).public_description ?? null
            }
          />
        </div>
      </section>
    </div>
  );
}
