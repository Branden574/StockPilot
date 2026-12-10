import { redirect } from 'next/navigation';

import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { PageHeader, PageHeaderBackLink } from '@/components/patterns/page-header';
import { StatePanel } from '@/components/patterns/state-panel';
import { RentalCreateForm } from '@/components/rentals/rental-create-form';
import type { AisleSummary, CatalogItem } from '@/components/orders/v2/types';
import { requireOrgContext } from '@/lib/auth/session';
import { checkModuleAccess } from '@/lib/modules/module-gate';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  CATALOG_ROW_CEILING,
  loadCatalogThumbMapCached,
  type CatalogItemMedia,
} from '@/server/loaders/orders-new-catalog';
import { InventoryService } from '@/server/services/inventory';
import { ServiceError, withContext } from '@/server/services/context';
import { fetchAllRowsByIds, reportDegradedRead } from '@/server/services/lib/fetch-by-ids';
import { fetchAllRows } from '@/server/services/lib/paginate';
import { RentalsService } from '@/server/services/rentals';
import { WarehousesService } from '@/server/services/warehouses';
import { fetchRackHoldingsByItem } from '@/server/services/rack-holdings';
import { can, resolvePlacement } from '@stockpilot/core';

// The Liquid Glass operations composition (stage 4: pages/ops.css, the
// shared frame, and the board's own file where there is one): every rule is
// scoped to this page's [data-glass-page] root and to glass, so Classic never
// matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/ops.css';

/**
 * An external book cover kept on the item (bulk-imported books have no
 * item_images row). The same rule ItemImagesService.primaryMasterUrlsForItems
 * applies when the deferred photo request resolves one.
 */
function coverUrlFrom(customFields: Record<string, unknown> | null): string | null {
  const url = customFields?.thumbnail_url;
  return typeof url === 'string' && url.length > 0 && url.length < 2000 ? url : null;
}

function buildAisles(items: CatalogItem[]): AisleSummary[] {
  const byId = new Map<string | null, { name: string; count: number }>();
  for (const it of items) {
    const key = it.categoryId ?? null;
    const name = it.categoryName ?? 'Uncategorized';
    const existing = byId.get(key);
    if (existing) {
      existing.count++;
    } else {
      byId.set(key, { name, count: 1 });
    }
  }

  const named: AisleSummary[] = [];
  let uncat: AisleSummary | null = null;

  for (const [id, { name, count }] of byId.entries()) {
    if (id === null) {
      uncat = { id: null, name: 'Uncategorized', itemCount: count };
    } else {
      named.push({ id, name, itemCount: count });
    }
  }

  named.sort((a, b) => a.name.localeCompare(b.name));
  return uncat ? [...named, uncat] : named;
}

export default async function NewRentalPage({
  searchParams,
}: {
  searchParams: Promise<{ warehouseId?: string }>;
}) {
  const ctx = await requireOrgContext();
  if (!can(ctx, 'rentals:create')) {
    redirect('/dashboard/rentals');
  }
  // With the Rentals module off, the rentals service refuses the borrower
  // read below, and this page fell to the error screen ("Something broke
  // loading this page", sign out and back in) instead of saying the module
  // is off. It now shows the checkouts list's module-off panel. The module
  // set came with the request's membership, so this costs no extra round
  // trip; a member without rentals:create is still sent to the list first.
  // When the module set could not be read, the page says it could not check
  // and offers Try again (which keeps the warehouse in the URL), and still
  // reads nothing.
  const moduleAccess = await checkModuleAccess('rentals');
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="rentals" access={moduleAccess} />;
  }

  const params = await searchParams;

  // withContext() is the request's one service context (React-cached: the
  // same one both services are built on). Its client is the caller's own
  // cookie client, so row level security applies to what it reads.
  const [warehousesSvc, rentalsSvc, { supabase: callerClient }] = await Promise.all([
    WarehousesService.forCurrentUser(),
    RentalsService.forCurrentUser(),
    withContext(),
  ]);

  const warehouses = (await warehousesSvc.listNames()).map((w) => ({
    id: w.id,
    name: w.name,
  }));

  if (warehouses.length === 0) {
    return (
      <div
        className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
        data-glass-page="ops"
        data-glass-view="rental-new"
        data-glass-width="form"
      >
        <PageHeader
          back={
            <PageHeaderBackLink href="/dashboard/rentals">← Back to rentals</PageHeaderBackLink>
          }
          title="New rental"
        />
        <StatePanel
          kind="empty"
          size="sm"
          headingLevel={null}
          title="No active warehouses are configured. Ask an admin to add one."
        />
      </div>
    );
  }

  const requestedId = params.warehouseId;
  const fallbackId = warehouses[0]?.id ?? '';
  const warehouseId = warehouses.find((w) => w.id === requestedId)?.id ?? fallbackId;

  // Load rental items (is_rental=true) for the selected warehouse.
  //
  // WITH THE CALLER'S OWN CLIENT, so inventory_items_select decides which rows
  // come back: the caller's warehouses, the charter of a charter-scoped
  // assignment, and a restricted viewer's categories. This read used the
  // service-role client, filtered by org, warehouse, status, is_rental and
  // deleted_at only, so a charter- or category-scoped member with
  // rentals:create was shown the names, SKUs, stock, prices and unit costs of
  // rental items they cannot read, each with a signed photo URL (2026-09-28).
  // create_rental refuses those items anyway (0361, caller_can_read_item), so
  // they were never rentable here. EVERYTHING below is keyed by the ids this
  // read returns: the reservations, the rack holdings, the category names and
  // the photos. The service-role client that remains reads only rows of
  // those ids.
  //
  // Three reads that need only the warehouse run together: the rental items,
  // the team members for the borrower picker, and the item PHOTOS.
  //
  // PHOTOS arrive in this page's HTML. They used to come only from a request
  // the browser made after the page loaded, and that request resolved a
  // signed URL for EVERY orderable item in the warehouse (up to 500) to show
  // a handful of rentals: about five seconds before any rental photo
  // appeared (ACE, 2026-09-25). The photos now come from the orders
  // storefront's warehouse thumbnail map (server/loaders/orders-new-catalog.ts):
  // one cached entry per warehouse, signed in ONE batched storage call and
  // not per item, kept warm by the prewarm cron for the busiest
  // organizations, and shared with the Orders page. A warm visit makes no
  // storage call at all. The map is up to 4 hours old and nothing refreshes it
  // when a photo changes, so the form's deferred request (rental items only)
  // reads the photos fresh and corrects any card whose photo was added,
  // replaced or removed since the map was built, or whose map failed.
  //
  // The map is WAREHOUSE-WIDE (every photographed item, whoever asks). It
  // only ever decorates the items the caller's own read returned, and the
  // map itself never leaves the server (the Orders storefront's rule,
  // loadCatalogBundle).
  const supabase = createAdminClient();
  const [{ data: rentalItemsData, error: rentalItemsError }, mediaByItemId, members] =
    await Promise.all([
      // Every rental item, paged past PostgREST's 1000-row max_rows. This was a
      // 500-row limit by name, the same limit that hid 65 Warehouse A items from the
      // Orders catalog on 2026-09-25. The rentals-only photo request
      // (api/orders/catalog-thumbnails) repeats this read filter for filter.
      fetchAllRows(
        (from, to) =>
          callerClient
            .from('inventory_items')
            .select(
              'id, name, sku, quantity_on_hand, warehouse_id, item_type, custom_fields, bin_location, category_id, retail_price, unit_cost, reorder_point',
            )
            .eq('organization_id', ctx.organizationId)
            .eq('warehouse_id', warehouseId)
            .eq('status', 'active')
            .eq('is_rental', true)
            .is('deleted_at', null)
            .order('name', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { cap: CATALOG_ROW_CEILING },
      ).then(
        (data) => ({ data, error: null }),
        (err: unknown) => ({
          data: null,
          error: {
            message:
              err instanceof ServiceError
                ? (err.internalDetail ?? err.message)
                : err instanceof Error
                  ? err.message
                  : String(err),
          },
        }),
      ),
      // A failed map is not cached (the loader throws); this visit shows the
      // cards without photos and the form's deferred request fills them.
      loadCatalogThumbMapCached(ctx.organizationId, warehouseId).catch((err: unknown) => {
        console.warn(
          `[rentals/new] thumb map unavailable: ${err instanceof Error ? err.message : String(err)}`,
        );
        return {} as Record<string, CatalogItemMedia>;
      }),
      // The borrower picker's team members: the same query the phone's picker
      // reads through GET /api/v1/rentals/borrowers (accepted members only, the
      // ones create_rental accepts).
      rentalsSvc.listBorrowerMembers(),
    ]);
  // An ignored error here was an empty catalog: "no rental items" for a
  // warehouse that has them. The error boundary offers a retry instead.
  if (rentalItemsError) {
    throw new Error(`[rentals/new] rental items read failed: ${rentalItemsError.message}`);
  }
  if (rentalItemsData.length >= CATALOG_ROW_CEILING) {
    console.error(
      `[rentals/new] rental items reached the ${CATALOG_ROW_CEILING}-row ceiling for warehouse ${warehouseId}: items past it are not shown`,
    );
  }

  // Get reservations for these items
  const rentalItemIds = ((rentalItemsData ?? []) as Array<{ id: string }>).map((r) => r.id);

  // Category names are labels only: a failed batch shows the aisles as
  // uncategorized, reported, rather than failing the page.
  const categoryIds = [
    ...new Set(
      ((rentalItemsData ?? []) as Array<{ category_id: string | null }>)
        .map((r) => r.category_id)
        .filter(Boolean) as string[],
    ),
  ];

  // The three reads below need only the item ids, so they run together
  // rather than one after another (each is its own trip to the database).
  const [rackHoldingsByItemId, reservedByItem, categoryNames] = await Promise.all([
    // Rack/crate HOLDINGS for the catalog, scoped to the warehouse the page is
    // showing. WHERE THE STOCK IS, as against what each row's custom_fields
    // remember — without this the card label preferred the item's rack pair
    // over everything, and a put-away into a position-less crate (mig 0335)
    // leaves that pair naming the rack the stock has left.
    fetchRackHoldingsByItem(
      { supabase, organizationId: ctx.organizationId },
      rentalItemIds,
      warehouseId,
    ),
    // Reservations decide what is available to rent. Up to
    // CATALOG_ROW_CEILING items: one `.in()` of them all fails past ~215
    // locally and ~395 in production, and with its error ignored that was
    // "nothing reserved", so an item already out on another rental looked
    // available. The service batches and pages the read and THROWS on a
    // failed batch. (Every org member can read the org's reservations, so the
    // caller's own client sees what the admin client did.)
    InventoryService.forCurrentUser().then((svc) => svc.reservedQuantityByItemIds(rentalItemIds)),
    fetchAllRowsByIds<{ id: string; name: string }>(
      categoryIds,
      (batch) => (from, to) =>
        supabase
          .from('categories')
          .select('id, name')
          .eq('organization_id', ctx.organizationId)
          .in('id', batch)
          .order('id', { ascending: true })
          .range(from, to),
    ).then(
      (cats) => new Map(cats.map((c) => [c.id, c.name])),
      (err: unknown) => {
        reportDegradedRead('rentals.new.category_names', err, { categories: categoryIds.length });
        return new Map<string, string>();
      },
    ),
  ]);

  const items: CatalogItem[] = (
    (rentalItemsData ?? []) as Array<{
      id: string;
      name: string;
      sku: string;
      quantity_on_hand: number;
      warehouse_id: string;
      item_type: string | null;
      custom_fields: Record<string, unknown> | null;
      bin_location: string | null;
      category_id: string | null;
      retail_price: number | null;
      unit_cost: number | null;
      reorder_point: number;
    }>
  ).map((it) => {
    // The card's walk-to label. The rack pair used to be lifted off
    // custom_fields and preferred over bin_location right here — the exact
    // INVERSION of the sibling orders catalog loader (server/loaders/
    // orders-new-catalog.ts), and the reason this page could send someone to
    // rack 38-A for stock sitting in "Blue Shelf". The precedence is now
    // resolvePlacement's; this only picks the compact rendering the card has
    // room for (bare "38-A", not "Rack 38-A").
    const res = resolvePlacement({
      itemType: it.item_type,
      customFields: it.custom_fields,
      binLocation: it.bin_location,
      holdings: rackHoldingsByItemId.get(it.id),
    });
    const rackLabel =
      res.source === 'holdings'
        ? res.holdings
            .map((h) => h.name)
            .sort((a, b) => a.localeCompare(b))
            .join(', ')
        : res.source === 'structured'
          ? res.rackLabel
          : res.source === 'bin'
            ? res.binLocation
            : null;
    const media = mediaByItemId[it.id];

    return {
      id: it.id,
      sku: it.sku,
      name: it.name,
      warehouseId: it.warehouse_id,
      quantityOnHand: it.quantity_on_hand,
      reservedQuantity: reservedByItem.get(it.id) ?? 0,
      itemType: it.item_type,
      categoryId: it.category_id,
      categoryName: it.category_id ? (categoryNames.get(it.category_id) ?? null) : null,
      // Rentals don't track charter assignment — they circulate across
      // every charter the warehouse services. Leave the charter
      // fields null so the item card hides the charter ribbon.
      charterId: null,
      charterName: null,
      charterCode: null,
      rackLabel,
      // The item's uploaded photo from the warehouse map, else its book
      // cover; the blur-up only while there is no photo URL (the storefront's
      // payload rule, loadCatalogBundle).
      imageUrl: media?.url ?? coverUrlFrom(it.custom_fields),
      lqip: media?.url ? null : (media?.lqip ?? null),
      price: it.retail_price ?? it.unit_cost ?? null,
      reorderPoint: it.reorder_point,
    };
  });

  const aisles = buildAisles(items);

  return (
    // The page box every redesigned dashboard page shares (max 1320, 16 px
    // gutters on a phone).
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
      data-glass-page="ops"
      data-glass-view="rental-new"
    >
      <PageHeader
        back={<PageHeaderBackLink href="/dashboard/rentals">← Back to rentals</PageHeaderBackLink>}
        title="New rental"
        subline="Choose a borrower (a team member or anyone else), pick the items to check out, and set a return date."
      />

      <RentalCreateForm
        warehouses={warehouses}
        warehouseId={warehouseId}
        items={items}
        aisles={aisles}
        members={members}
        viewerRole={ctx.role}
        viewerUserId={ctx.userId}
      />
    </div>
  );
}
