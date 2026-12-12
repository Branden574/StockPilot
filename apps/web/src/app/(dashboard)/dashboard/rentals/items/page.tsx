import { Boxes } from 'lucide-react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import Link from 'next/link';

import { PageHeader } from '@/components/patterns/page-header';
import { RentalsTabs } from '@/components/rentals/rentals-tabs';
import { ArchiveViewToggle } from '@/components/ui/archive-view-toggle';
import { EmptyState } from '@/components/ui/empty-state';
import { InventoryTable } from '@/components/inventory/inventory-table';
import { INVENTORY_VIEW_COOKIES, parseInventoryView } from '@/components/inventory/inventory-grid';
import { ElsewhereUnavailableNotice } from '@/components/inventory/elsewhere-unavailable-notice';
import { Button } from '@/components/ui/button';
import { can, isRentalItemRow } from '@stockpilot/core';
import { CategoriesService } from '@/server/services/categories';
import { ChartersService } from '@/server/services/charters';
import { InventoryService } from '@/server/services/inventory';
import { ItemImagesService } from '@/server/services/item-images';
import { LocationsService } from '@/server/services/locations';
import { getItemTrends } from '@/server/services/movements';
import { SuppliersService } from '@/server/services/suppliers';
import { TagsService } from '@/server/services/tags';
import { readCharterCellLabels } from '@/server/services/lib/unoffered-choices';
import { charterCellLookup } from '@/lib/charter-display';
import { requireOrgContext } from '@/lib/auth/session';
import { listFilterActive } from '@/lib/inventory/list-filter-active';
import { checkModuleAccess } from '@/lib/modules/module-gate';

// The Liquid Glass list composition the Items page draws (Items.dc.html): the
// rental items list is the same InventoryTable, and every rule is scoped to
// the [data-glass-page] root and to glass, so Classic never matches it
// (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/items.css';

const PAGE_SIZE = 50;

type SortParam =
  | 'updated_desc'
  | 'updated_asc'
  | 'name_asc'
  | 'name_desc'
  | 'sku_asc'
  | 'sku_desc'
  | 'qty_desc'
  | 'qty_asc'
  | 'created_desc'
  | 'created_asc';

const VALID_SORTS = new Set<SortParam>([
  'updated_desc',
  'updated_asc',
  'name_asc',
  'name_desc',
  'sku_asc',
  'sku_desc',
  'qty_desc',
  'qty_asc',
  'created_desc',
  'created_asc',
]);

function parseSort(value: string | undefined): SortParam {
  return value && VALID_SORTS.has(value as SortParam) ? (value as SortParam) : 'updated_desc';
}

function parseIdList(value: string | string[] | undefined): string[] {
  if (!value) return [];
  return Array.isArray(value) ? value.filter(Boolean) : [value];
}

export default async function RentalItemsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    stock?: string;
    page?: string;
    sort?: string;
    cat?: string | string[];
    loc?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const page = Math.max(1, Number(params.page) || 1);

  const [
    inventorySvc,
    categoriesSvc,
    locationsSvc,
    suppliersSvc,
    tagsSvc,
    chartersSvc,
    imagesSvc,
    sessionCtx,
    cookieStore,
  ] = await Promise.all([
    InventoryService.forCurrentUser(),
    CategoriesService.forCurrentUser(),
    LocationsService.forCurrentUser(),
    SuppliersService.forCurrentUser(),
    TagsService.forCurrentUser(),
    ChartersService.forCurrentUser(),
    ItemImagesService.forCurrentUser(),
    requireOrgContext(),
    cookies(),
  ]);
  // The page asks what the Items page asks (items:read), before any of its
  // lists is read. The services above only build the member's context; none
  // has read a row yet.
  if (!can(sessionCtx, 'items:read')) redirect('/dashboard');
  // The viewer's Table / Grid choice for this list (its own cookie, a
  // presentation preference: no database read). The table renders it in the
  // first paint, so a Grid viewer never sees the table first (P3.2
  // "Preference storage").
  const initialView = parseInventoryView(
    cookieStore.get(INVENTORY_VIEW_COOKIES.rentalItems)?.value,
  );

  const lifecycleStatus =
    params.status === 'archived' ||
    params.status === 'discontinued' ||
    params.status === 'all' ||
    params.status === 'active'
      ? params.status
      : 'active';

  const sort = parseSort(params.sort);
  const categoryIds = parseIdList(params.cat);
  const locationIds = parseIdList(params.loc);

  // The database returns ONLY rentals (`rentalsOnly`), so a page is 50
  // rentals and `total` counts rentals. This used to ask for every item
  // (`includeRentals`) and keep the rentals among the first 50, which hid
  // every rental that was not among the 50 most recently updated items —
  // see the `rentalsOnly` doc in InventoryService. Any type: a rental can be
  // a product or a book (the shared `rentalItemsPredicate`).
  const inventory = await inventorySvc.list({
    q: params.q,
    status: lifecycleStatus,
    lowStock: params.stock === 'low',
    outOfStock: params.stock === 'out',
    itemType: 'all',
    categoryIds,
    locationIds,
    sort,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
    rentalsOnly: true,
    // The table's placement columns add holdings up next to on hand, so they
    // need the stock a staff member or viewer cannot see (0371).
    withElsewhere: true,
  });

  // Belt and braces: the query already guarantees this, and a row that is
  // not a rental must never render on the rentals page.
  const rentalItems = inventory.items.filter((i) =>
    isRentalItemRow(i as { is_rental?: boolean | null }),
  );
  const rentalTotal = inventory.total;

  const [categories, locations, suppliers, tags, charterLabels] = await Promise.all([
    categoriesSvc.list(),
    locationsSvc.list({ sitesOnly: true }),
    suppliersSvc.listForLookups(),
    tagsSvc.list(),
    // The Charter column is always shown: name every charter a rental item
    // can carry, active or not. Without them every tagged item read
    // "Generic" (B97). This page offers no Charter filter.
    readCharterCellLabels(() => chartersSvc.listLabels(), 'rentals.charter_cell_labels'),
  ]);

  const itemIdList = rentalItems.map((i) => i.id);
  const [trends, imagesById, reservedByItem] = await Promise.all([
    getItemTrends(rentalItems.map((i) => ({ id: i.id, quantityOnHand: i.quantity_on_hand }))),
    imagesSvc.primaryImagesWithThumbsForItems(itemIdList),
    // Rentals reserve stock instead of decrementing on-hand — surface
    // available + out-on-rental per row. Same active-reservation sum the
    // /rentals/new catalog uses.
    inventorySvc.reservedQuantityByItemIds(itemIdList),
  ]);

  const itemsWithImages = rentalItems.map((i) => {
    const cf = (i as { custom_fields?: Record<string, unknown> | null }).custom_fields;
    const cfThumb =
      cf && typeof cf === 'object' && typeof cf.thumbnail_url === 'string'
        ? (cf.thumbnail_url as string)
        : null;
    const img = imagesById.get(i.id);
    return {
      ...i,
      image_url: img?.url ?? cfThumb ?? null,
      image_thumb_url: img?.thumbUrl ?? null,
      image_lqip: img?.lqip ?? null,
    };
  });

  const lookups = {
    categories: new Map(
      categories.map((c) => [
        c.id as string,
        { name: c.name as string, color: (c.color as string | null) ?? null },
      ]),
    ),
    locations: new Map(locations.map((l) => [l.id as string, { name: l.name as string }])),
    charters: charterCellLookup([], charterLabels),
  };

  const canCreate = can(sessionCtx, 'items:create');
  // The bulk bar (B11 part 4): its edit actions (Set, tags, Archive, Restore)
  // answer only items:update, and Create draft POs only the Purchase orders
  // module with purchase_orders:manage and purchase_orders:read
  // (PurchaseOrdersService.createDraftsFromItems). The module read is
  // request-cached.
  const canEditItems = can(sessionCtx, 'items:update');
  const canDraftPos =
    can(sessionCtx, 'purchase_orders:manage') &&
    can(sessionCtx, 'purchase_orders:read') &&
    (await checkModuleAccess('purchase_orders')).enabled;
  // A filter or a search that leaves nothing is the table's own no-match
  // state, with the filter bar, the active chips and "Clear all filters", as
  // on Items and Books (grouping walk 2026-10-20, W4 no-match): it used to be
  // "No rental items yet" with an offer to add a first one whenever the view
  // had no search or stock view, and a search had a page-level state without
  // the bar: its words ("No rental items match your search", "Clear search")
  // are the table's now, unchanged (listEmptyMessage, rentalsOnly). Only what
  // this page's list applies counts (it reads no charter, rack, Expected or
  // Auto-archived only); the empty states below are for a list with nothing
  // in it and no filter at all.
  const filtered = listFilterActive({
    q: params.q,
    status: params.status,
    stock: params.stock,
    cat: params.cat,
    loc: params.loc,
  });

  return (
    // The page box every redesigned dashboard page shares (max 1320, 16 px
    // gutters on a phone).
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
      data-glass-page="items"
    >
      <PageHeader
        title="Rentals"
        subline={
          lifecycleStatus === 'archived'
            ? 'Archived rental items.'
            : 'Items available for rental — canopies, supplies, equipment.'
        }
        actions={
          <ArchiveViewToggle
            paramName="status"
            view={lifecycleStatus === 'archived' ? 'archived' : 'active'}
          />
        }
        primaryAction={
          canCreate && lifecycleStatus !== 'archived' ? (
            <Button asChild variant="gradient">
              <Link href="/dashboard/rentals/items/new">+ New item</Link>
            </Button>
          ) : undefined
        }
      />

      {/* Section tabs */}
      <RentalsTabs activeTab="items" />

      <div className="min-w-0">
        {rentalTotal === 0 && !filtered && lifecycleStatus === 'archived' ? (
          <EmptyState
            icon={Boxes}
            title="No archived rental items"
            description="Nothing here yet."
            cta={{ label: 'Back to active rental items', href: '/dashboard/rentals/items' }}
          />
        ) : rentalTotal === 0 && !filtered ? (
          <EmptyState
            icon={Boxes}
            title="No rental items yet"
            description={
              canCreate
                ? 'Add canopies, supplies, and other circulating assets that staff can check out.'
                : 'No rental items have been added yet.'
            }
            cta={
              canCreate
                ? { label: 'Add your first rental item', href: '/dashboard/rentals/items/new' }
                : undefined
            }
          />
        ) : (
          <ElsewhereUnavailableNotice unavailable={inventory.elsewhereUnavailable}>
            {/* No canExport, so no Export here for anyone (B68): every export
                reads only non-rental items, so it saved items from the Items
                list, or a file with no rows. */}
            <InventoryTable
              items={itemsWithImages}
              total={rentalTotal}
              lookups={lookups}
              canCreate={canCreate}
              canEditItems={canEditItems}
              canDraftPos={canDraftPos}
              categories={categories.map((c) => ({
                id: c.id as string,
                name: c.name as string,
              }))}
              locations={locations.map((l) => ({
                id: l.id as string,
                name: l.name as string,
              }))}
              suppliers={suppliers.map((s) => ({
                id: s.id as string,
                name: s.name as string,
              }))}
              tags={tags.map((t) => ({ id: t.id, name: t.name, color: t.color }))}
              initialQuery={params.q}
              page={page}
              pageSize={PAGE_SIZE}
              trends={trends}
              rowLinkPrefix="/dashboard/rentals/items"
              basePath="/dashboard/rentals/items"
              activeWarehouseId={null}
              currentUserId={sessionCtx.userId}
              reservedByItem={reservedByItem}
              // The search box asks for this page's own set: rentals of
              // every type (the list above passes rentalsOnly too).
              rentalsOnly
              initialView={initialView}
            />
          </ElsewhereUnavailableNotice>
        )}
      </div>
    </div>
  );
}
