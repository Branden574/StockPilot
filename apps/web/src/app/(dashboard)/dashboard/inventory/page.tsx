import type { Metadata } from 'next';
import { Boxes } from 'lucide-react';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Inventory' };

import { ArchiveViewToggle } from '@/components/ui/archive-view-toggle';
import { EmptyState } from '@/components/ui/empty-state';
import { InventoryTable, type InstantAdoptedPayload } from '@/components/inventory/inventory-table';
import { INVENTORY_VIEW_COOKIES, parseInventoryView } from '@/components/inventory/inventory-grid';
import { PageHeader } from '@/components/patterns/page-header';
import { PerfUseful } from '@/components/perf/perf-useful';
import { RackFilterDropdown } from '@/components/inventory/rack-filter-dropdown';
import { Button } from '@/components/ui/button';
import { can, countStartAllowed, isManagerOrAbove, type Role } from '@stockpilot/core';
import { expandPlacementRows } from '@/lib/placements';
import {
  packInventoryClientRows,
  toInventoryClientRows,
  withoutFlatTrends,
  type InventoryClientRow,
} from '@/lib/inventory/client-row';
import { ElsewhereUnavailableNotice } from '@/components/inventory/elsewhere-unavailable-notice';
import {
  deriveInstantView,
  instantStateFromPageParams,
  parseRevealGroupParam,
  type InstantFirstPage,
  type PlannedServerPage,
  INSTANT_MODE_MAX_ROWS,
} from '@/lib/inventory/instant-mode';
import {
  itemsTypeNarrowing,
  listFilterActive,
  otherWarehouseHintApplies,
} from '@/lib/inventory/list-filter-active';
import {
  ALL_WAREHOUSES_KEY,
  canUseSharedInventoryCaches,
  deriveInventoryTrends,
  isDefaultInventoryView,
  loadInventoryDataset,
  loadInventoryList,
  loadInventoryLookups,
  loadInventoryTrendBuckets,
  resolveInventoryListImages,
  type InventoryListItemRow,
  type InventoryListLookups,
  type InventoryPlacementLine,
} from '@/server/loaders/inventory-list';
import { CategoriesService } from '@/server/services/categories';
import { charterCellLookup } from '@/lib/charter-display';
import { ChartersService } from '@/server/services/charters';
import { readCharterCellLabels } from '@/server/services/lib/unoffered-choices';
import { InventoryService } from '@/server/services/inventory';
import { ItemImagesService } from '@/server/services/item-images';
import {
  displayGroupFields,
  readDisplayGroupsByItemIds,
} from '@/server/services/lib/display-groups';
import { planLivePage, readPlannedPage } from '@/server/services/lib/planned-page';
import { tryKeysetFirstPage } from '@/server/services/lib/keyset-page';
import {
  isKeysetSort,
  makePagedReadInfo,
  type KeysetSort,
  type PagedReadInfo,
} from '@/lib/inventory/keyset-read';
import { withContext } from '@/server/services/context';
import { LocationsService } from '@/server/services/locations';
import { getItemTrends } from '@/server/services/movements';
import { SavedViewsService } from '@/server/services/saved-views';
import { loadCountingUnits, loadCountingUnitsForOrg } from '@/server/services/size-run-display';
import { SuppliersService } from '@/server/services/suppliers';
import { TagsService } from '@/server/services/tags';
import { requireOrgContext } from '@/lib/auth/session';
import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { hasNoWarehouseToAddTo } from '@/lib/inventory/no-warehouse-to-add-to';
import {
  getWarehousesForRequest,
  getModulesForRequest,
  readWarehousesForRequest,
} from '@/lib/dashboard/request-cache';
import { effectiveNavLabel } from '@/lib/nav-labels';
import { getActiveWarehouseFilter } from '@/lib/warehouse-filter';
import {
  buildWarehouseScope,
  scopedWarehouseMessage,
  type WarehouseScope,
} from '@/lib/warehouse-scope';
import { ScopedWarehouseNotice } from '@/components/dashboard/scoped-warehouse-notice';
import { ClearWarehouseFilterButton } from '@/components/inventory/clear-warehouse-filter-button';
import { createClient } from '@/lib/supabase/server';
import { countMatchesInOtherWarehouses } from '@/server/services/lib/other-warehouse-matches';
import { PageTour } from '@/components/onboarding/page-tour';
import { ReadFailedPanel } from '@/components/patterns/read-failed-panel';
import { readInPage } from '@/lib/dashboard/in-page-read';
import { TourSampleItem } from '@/components/onboarding/tour-sample-item';
import { ITEMS_PAGE_TOUR } from '@/lib/onboarding/tours';

// The Liquid Glass list composition (Items.dc.html, Books.dc.html): every rule
// is scoped to this page's [data-glass-page] root and to glass, so classic
// never matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/items.css';

// Dropped from 50 → 30 after the Playwright speed sweep showed the
// inventory list pulling ~3 MB and 6.2s to load on a warm cache. The
// DB query + row render + per-row image fetch all scale ~linearly
// with page size; 30 keeps a useful density for power users while
// shaving roughly 40% off load weight. Pagination still serves users
// who need to scan further.
const PAGE_SIZE = 30;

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

type InventorySearchParams = {
  q?: string;
  status?: string;
  stock?: string;
  /** '1' narrows the Archived view to system-archived rows only (Task 8's
   *  "Auto-archived only" filter chip). */
  auto?: string;
  /** '1' = the "Expected" chip view (mig 0277): ONLY items auto-created
   *  from inbound POs that have never received stock. The default view
   *  excludes those rows entirely. */
  expected?: string;
  type?: string;
  page?: string;
  sort?: string;
  cat?: string | string[];
  loc?: string | string[];
  charter?: string | string[];
  rack?: string;
  /** A display group's id: open the page that draws its header (the "Show
   *  it" link after Group selected, B5). The table drops it from the address
   *  once that page is on screen. */
  group?: string | string[];
};

export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<InventorySearchParams>;
}) {
  const params = await searchParams;

  const lifecycleStatus =
    params.status === 'archived' ||
    params.status === 'discontinued' ||
    params.status === 'all' ||
    params.status === 'active'
      ? params.status
      : 'active';

  // Default Items tab is products only; pass ?type=all|book|asset|consumable
  // to widen. The dashboard's "Review low stock" link uses ?type=all so the
  // user sees every low-stock row regardless of item_type.
  const itemType =
    params.type === 'all' ||
    params.type === 'book' ||
    params.type === 'asset' ||
    params.type === 'consumable' ||
    params.type === 'product'
      ? params.type
      : 'product';
  const showingAllTypes = itemType === 'all';

  // When the page is showing every item type (?type=all) we need the
  // rack dropdown to include both items-scope and books-scope racks so
  // the deep-link from the dashboard's all-types view doesn't show a
  // partial list. Otherwise we stick to the items scope.
  const rackScope: 'items' | 'books' | 'all' = itemType === 'all' ? 'all' : 'items';

  // Chrome-only dependencies: the request-cached auth context (fast — the
  // dashboard layout already resolved it) gates the create/import buttons,
  // and the rack list feeds the toolbar dropdown. The heading inherits a
  // per-org nav rename (Settings → Navigation) off the request-cached org
  // row — no extra fetch.
  //
  // The racks RPC is CHAINED INSIDE the Promise.all (not awaited after it):
  // a separate sequential await put one full DB round trip between the
  // skeleton and the real toolbar — and therefore in front of the table
  // — on EVERY hard load (cold-start plan rank 2). withContext is
  // request-cached, so the chain adds no duplicate auth work.
  //
  // The TABLE starts in the same Promise.all. It used to be a child Server
  // Component, which React only begins rendering once this function has
  // returned its JSX, i.e. after the racks RPC: every row read (saved views,
  // the cached list, image signing) queued behind one more Supabase round
  // trip on every Dashboard -> Inventory click. Calls from Vercel to Supabase
  // stall 1-8 s at Supabase's entry point on 3-5% of weekday calls (logs,
  // 2026-09-22), and a stall anywhere in a serial chain stalls the page. As a
  // plain async function called here, the table's reads run alongside the
  // header's, and the page (one reveal: it streams nothing until all of it is
  // ready) waits for the slower of the two instead of their sum.
  //
  // THE PAGE ASKS WHAT ITS SIDEBAR ENTRY ASKS (items:read) before any of
  // those reads start: a member without it is sent to the dashboard and no
  // rack, saved view or item is read. The service for the racks read starts
  // beside the question, not after it: it builds the service context (which
  // every read below waits for anyway) and reads no item, so the answer adds
  // no round trip in front of the reads. Its rejection is observed here
  // because a refusal returns before anything awaits it.
  const inventoryService = InventoryService.forCurrentUser();
  inventoryService.catch(() => {});
  if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');
  //
  // A FAILED READ IS THE PAGE'S OWN STATE (N152). The racks and the table each
  // answer through readInPage, so a failure shows the title and header with
  // "We couldn't load items" and Try again, as Orders does, instead of
  // reaching the dashboard's crash card. The shell's fail-closed read, a
  // refusal, an ended session and a redirect are still thrown (readInPage).
  const [sessionCtx, heading, racksRead, tableRead, noWarehouse] = await Promise.all([
    requireOrgContext(),
    effectiveNavLabel('/dashboard/inventory', 'Inventory'),
    readInPage(
      'dashboard.inventory.racks',
      inventoryService.then((svc) => svc.listDistinctRacks({ scope: rackScope })),
    ),
    readInPage(
      'dashboard.inventory.list',
      inventoryTableSection({ params, lifecycleStatus, itemType }),
    ),
    hasNoWarehouseToAddTo(),
  ]);
  const racks = racksRead.ok ? racksRead.value : [];

  // Gate the create / import buttons on `items:create`. Viewers (read-
  // only role) and stock-adjust-only roles should NOT see entry points
  // for new items — the underlying page action also enforces this, but
  // hiding the button is the user-facing fix. A staff member with no
  // warehouse cannot add an item either (B96): the pages behind these
  // buttons only say so.
  const canCreate = can(sessionCtx, 'items:create') && !noWarehouse;

  return (
    // The page box every redesigned dashboard page shares (max 1320, 28 / 32
    // / 64 padding, 16 px gutters on a phone; the route skeleton draws it too).
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
      data-glass-page="items"
    >
      <PageHeader
        title={heading}
        subline={
          lifecycleStatus === 'archived'
            ? ARCHIVED_SUBLINE
            : showingAllTypes
              ? 'Showing every item type — products, books, assets, consumables.'
              : 'Items, SKUs, stock levels — searchable and sortable.'
        }
        // In the order they always sat: the view toggle, the rack filter, then
        // (creators, outside the Archived view) the tour and Import CSV, with
        // + New item last as the page's one accent action.
        actions={
          <>
            {/* Inventory pages use ?status=active|archived|discontinued|all
                (not ?view=); the toggle reads/writes that param so saved
                views + deep links keep their existing shape. Active drops
                the Archived view's "Auto-archived only" chip (?auto=1): no
                active item is auto-archived, so it would list nothing. */}
            <ArchiveViewToggle
              paramName="status"
              view={lifecycleStatus === 'archived' ? 'archived' : 'active'}
              archivedOnlyParams={['auto']}
            />
            <RackFilterDropdown racks={racks} />
            {canCreate && lifecycleStatus !== 'archived' && (
              <>
                <PageTour tour={ITEMS_PAGE_TOUR} />
                <Button asChild variant="outline">
                  <Link href="/dashboard/inventory/import">Import CSV</Link>
                </Button>
              </>
            )}
          </>
        }
        primaryAction={
          canCreate && lifecycleStatus !== 'archived' ? (
            <Button asChild variant="gradient">
              <Link href="/dashboard/inventory/new">+ New item</Link>
            </Button>
          ) : undefined
        }
      >
        {/* Warehouse-scoped users (staff/viewer): name the scope so an
            empty-looking list reads as "you're narrowed", not "broken".
            Renders null for all-access roles. */}
        <ScopedWarehouseNotice placementNote />
      </PageHeader>

      {/* ONE REVEAL. The table used to sit in its own <Suspense> under
          loading.tsx, so React revealed twice: skeleton -> header with an inner
          table skeleton -> rows. React holds each Suspense reveal until 300 ms
          after the previous one (react-dom-client FALLBACK_THROTTLE_MS), so
          rows could not appear before ~skeleton + 600 ms however fast the
          server was: measured minimum 631-663 ms on Dashboard -> Inventory vs
          345-379 ms on Orders, which reveals once. The route's skeleton
          already draws this header and table (TablePageSkeleton: the late
          skeleton on a slow navigation, the (dashboard) group's loading.tsx
          on a hard load; lib/navigation/route-skeletons.ts), so the page
          streams as one reveal. Do not re-add a Suspense with a visible
          fallback here, nor a loading.tsx for this route: either is a
          fallback React holds the page behind for 300 ms (the dataset
          adopter's fallback={null} boundary inside the table is fine: it
          draws nothing). */}
      <div className="min-w-0">
        {racksRead.ok && tableRead.ok ? tableRead.value : <ReadFailedPanel what="items" />}
      </div>
    </div>
  );
}

/**
 * The Archived view's line under the title. It used to say "Restore one by
 * editing it and setting status to Active", but the item form has no status
 * field (CONFLICTS D5): the way back is the selection bar's Restore.
 */
const ARCHIVED_SUBLINE =
  'Items you archived. Select one and choose Restore to make it active again.';

/**
 * Data both acquisition paths (cached default view / live filtered
 * view) normalize into before the shared render tail below. The item
 * rows carry the same columns either way — the loader's row type
 * mirrors InventoryService.list()'s select verbatim.
 */
type SectionData = {
  items: InventoryListItemRow[];
  total: number;
  valueOnHand: number;
  categories: Array<{ id: string; name: string; color: string | null }>;
  locations: Array<{ id: string; name: string }>;
  suppliers: Array<{ id: string; name: string }>;
  tags: Array<{ id: string; name: string; color: string | null }>;
  charters: Array<{ id: string; name: string; code: string | null }>;
  unlistedCharters: InventoryListLookups['unlistedCharters'];
  trends: Map<string, { qtySeries: number[]; moveSeries: number[] }>;
  placementMap: Map<string, InventoryPlacementLine[]>;
  /** F11-6 step b: the list is past the web cap and its first page was read by the paged read. The rows are
   *  already the table's rows (one per rack line); `items` is then empty. Absent at or under the cap, and when
   *  the paged read is not available: those views read exactly as before. */
  paged?: { rows: unknown[]; info: PagedReadInfo } | null;
  /** ACTIVE items awaiting first receipt (mig 0277) — the "Expected"
   *  chip's count badge (server mode; instant mode derives locally). */
  expectedCount: number;
  /** Live (staff/viewer) path only: the stock-in-other-warehouses read failed
   *  (0371), so the placement figures cover the viewer's own warehouses only
   *  and the page says so. Absent on the cached manager path, which sees every
   *  holding. */
  elsewhereUnavailable?: boolean;
  /** Cached default view only (loader's `firstPage`): `items` is page 1 of
   *  the instant derivation and this is what the table prints for it until
   *  the streamed dataset lands. null/absent: server mode, fixed slices. */
  firstPage?: InstantFirstPage | null;
  /** Live path (staff, viewers, anyone within the cap): this page planned
   *  group-aware over the whole filtered view (Phase 2). null over the cap:
   *  fixed server slices. */
  plannedPage?: PlannedServerPage | null;
};

/**
 * The full instant-mode dataset as an UNAWAITED promise for the streamed
 * default view. Assembly mirrors the awaited instant branch verbatim
 * (dataset rows → payload-diet signed URLs → full-dataset trends), but it
 * NEVER rejects: every failure — over-cap org (loadInventoryDataset →
 * null), a loader error, an image-signing error — resolves `null`, which
 * the client table reads via React.use() as "no instant upgrade, stay in
 * server mode." A rejecting promise crossing the RSC boundary would
 * surface as a client error; resolving null is the hard contract that
 * keeps recurring bug pattern #15 dead. The floating promise is observed
 * by React (it's a client-component prop), and its internal catch means
 * it can never become an unhandled rejection either.
 */
async function buildInstantAdoptedPayload(
  organizationId: string,
  warehouseKey: string,
): Promise<InstantAdoptedPayload | null> {
  try {
    const [dataset, trendBuckets] = await Promise.all([
      loadInventoryDataset(organizationId, warehouseKey, 'items'),
      loadInventoryTrendBuckets(organizationId),
    ]);
    if (!dataset) return null;
    // Payload-diet (thumb-only) rows — identical shape to the awaited
    // instant branch so a realtime refresh never flips the row shape. Only
    // the columns the table reads, packed (lib/inventory/client-row.ts).
    const items = toInventoryClientRows(
      await resolveInventoryListImages(organizationId, dataset.items, {
        payloadDiet: true,
      }),
    );
    return {
      items: packInventoryClientRows(items),
      placement: dataset.placement,
      // Full-dataset trends from the org-wide buckets (pure CPU) so every
      // locally-derived page has its sparklines ready the moment the
      // table flips into instant mode. A flat, unmoved trend is left out:
      // the table draws a row without one the same way.
      trends: withoutFlatTrends(
        deriveInventoryTrends(
          items.map((i) => ({ id: i.id, quantityOnHand: i.quantity_on_hand })),
          trendBuckets,
        ),
        items,
      ),
      view: 'items',
    };
  } catch (err) {
    console.warn(
      '[inventory page] instant dataset stream unavailable, staying in server mode:',
      err,
    );
    return null;
  }
}

/**
 * The table: item list + per-row trends/images + filter lookups, or the
 * empty state. A plain async function, not a component, so the page can
 * start it inside its own Promise.all (see the note there): as a child
 * component it only began after the header's awaits. It runs in the same
 * request, so every React.cache()d helper it calls is shared with the page.
 */
async function inventoryTableSection({
  params,
  lifecycleStatus,
  itemType,
}: {
  params: InventorySearchParams;
  lifecycleStatus: 'archived' | 'discontinued' | 'all' | 'active';
  itemType: 'all' | 'book' | 'asset' | 'consumable' | 'product';
}): Promise<ReactNode> {
  const page = Math.max(1, Number(params.page) || 1);
  // Saved views are strictly per-user — they never enter the shared
  // cache — and nothing else here feeds them, so the read starts before the
  // first await and overlaps everything below (it used to wait for this
  // Promise.all and the warehouse awaits after it). forCurrentUser resolves
  // auth itself through withContext (RLS-scoped client).
  const savedViewsPromise = SavedViewsService.forCurrentUser().then((svc) => svc.list('inventory'));
  // Keep the rejection observed even if the data path throws before the
  // await below — an unobserved rejection would crash the lambda.
  savedViewsPromise.catch(() => {});
  const [sessionCtx, warehouseFilter, cookieStore] = await Promise.all([
    requireOrgContext(),
    getActiveWarehouseFilter(),
    cookies(),
  ]);
  // The viewer's Table / Grid choice (a presentation preference, no database
  // read): the table renders it in the first paint, so a Grid viewer never
  // sees the table first. isDefaultInventoryView never sees it (not a URL
  // parameter), so the cached default view serves both.
  const initialView = parseInventoryView(cookieStore.get(INVENTORY_VIEW_COOKIES.items)?.value);
  // Warehouse-scoped users get the scoping explanation appended to any
  // zero-result empty state (mirrors the header's ScopedWarehouseNotice).
  // Manager-and-above are all-access by role — getWarehouseAccess answers
  // hasAllAccess = true for them on this SAME isManagerOrAbove test
  // (lib/auth/warehouse.ts) — so their scope is null without the warehouse
  // read this used to await in front of every row read. Staff/viewer (the
  // 0280 all-warehouses flag included) resolve it exactly as before, but
  // alongside the data path: only an empty state reads it. The scope, not
  // just its line, reaches the empty state, so a lookup that FAILED can be
  // told apart from one that found no warehouse (see inventoryEmptyState).
  const scopePromise: Promise<WarehouseScope | null> = isManagerOrAbove(sessionCtx.role as Role)
    ? Promise.resolve(null)
    : getWarehouseAccess().then(async (warehouseAccess) => {
        // "All warehouses" is a flag; item reads go by the assignment rows
        // (0280). A member with the flag and no rows reads nothing, so the
        // empty list must not say the organization has no items (N18). The
        // rule is unchanged: only the sentence under the empty list.
        if (warehouseAccess.hasAllAccess) {
          return warehouseAccess.readableIds.length === 0
            ? { hasAllAccess: false, warehouseNames: [] }
            : null;
        }
        const names = await readWarehousesForRequest(sessionCtx.organizationId);
        return buildWarehouseScope(warehouseAccess, names.failed ? null : names.rows);
      });
  // Observed now for the same reason as savedViewsPromise.
  scopePromise.catch(() => {});
  // A staff member with no warehouse is not offered "Add your first item"
  // (B96). The context has resolved here, so it never rejects; started now
  // so it runs beside the data path.
  const noWarehousePromise = hasNoWarehouseToAddTo();
  // The name of the warehouse the VIEW is narrowed to, when the visitor chose
  // one. The scoped note above covers the other case — a staff/viewer whose ACCESS
  // is narrowed — and is null for anyone with all access, which is exactly the
  // person who can set this filter and then forget it: the cookie lives a year
  // and is per browser, so a phone on "All warehouses" and a laptop on one
  // warehouse disagree about what inventory exists, silently. That is how an
  // item that is the only one in its warehouse goes missing from the web.
  const filteredWarehouseName = warehouseFilter
    ? ((await getWarehousesForRequest(sessionCtx.organizationId)).find(
        (w) => w.id === warehouseFilter,
      )?.name ?? null)
    : null;

  // Wrap each query so a single failure surfaces with its tag in Vercel
  // logs instead of the generic "Server Components render" error
  // message that omits details in production. Each promise stays in
  // Promise.all so the page parallelism is preserved.
  function tagged<T>(label: string, p: Promise<T>): Promise<T> {
    return p.catch((err) => {
      console.error(`[inventory page] ${label} failed:`, err);
      throw err;
    });
  }

  let data: SectionData | null = null;

  // ONE role-class gate for every org-shared cache read on this page —
  // the full default-view payload below AND the filtered views' lookup/
  // trend reuse further down. Staff/viewer are user-scoped (warehouse
  // assignments / category restrictions) and NEVER read a shared cache;
  // can(items:read) keeps a permission revocation from outliving the
  // cache the way raw RLS rows would not.
  const useSharedCaches = canUseSharedInventoryCaches(sessionCtx);

  const canCreate = can(sessionCtx, 'items:create');
  // Public-catalog visibility (P3): shows the "Set public visibility" bulk
  // action in the table's bulk bar; the server action re-asserts.
  const canSetPublicVisibility = can(sessionCtx, 'public_links:manage');
  // Ungroup (0399): the bulk bar offers it only to a viewer who can edit items.
  const canUngroup = can(sessionCtx, 'items:update');
  // Group selected (0400): a group's header offers Rename to a manager only
  // (apply_item_grouping refuses anyone else on the role alone, SEC-1).
  const canRenameGroups = canUngroup && isManagerOrAbove(sessionCtx.role as Role);
  // Ungroup anything (owner 2026-10-12): Ungroup also takes a record out of
  // its size family for a viewer who may unlink one (unlinkItems' gate:
  // sports:manage with the sports module on). getModulesForRequest is
  // request-cached, so this costs no extra round trip.
  const canUnlinkFamilies =
    canUngroup &&
    can(sessionCtx, 'sports:manage') &&
    (await getModulesForRequest(sessionCtx.organizationId)).has('sports');
  // "Start an order" bulk shortcut: viewer can place order requests AND the
  // (optional) orders module is on. getModulesForRequest is request-cached and
  // shared with the layout, so this costs no extra round trip.
  const canStartOrder =
    can(sessionCtx, 'orders:request') &&
    (await getModulesForRequest(sessionCtx.organizationId)).has('orders');
  // Export (B68): only with items:export, which the export, its sample and export.csv check.
  const canExport = can(sessionCtx, 'items:export');
  // The bulk bar's Create draft POs (B11 part 4): what drafting asks
  // (PurchaseOrdersService.createDraftsFromItems), the Purchase orders module
  // with purchase_orders:manage and purchase_orders:read. The bar's edit
  // actions take canUngroup below: the same items:update.
  const canDraftPos =
    can(sessionCtx, 'purchase_orders:manage') &&
    can(sessionCtx, 'purchase_orders:read') &&
    (await getModulesForRequest(sessionCtx.organizationId)).has('purchase_orders');
  // The bulk "Cycle count" shortcut (B42): only for someone who can start a
  // count, by the server's floors (core countStartAllowed: a manager with
  // cycle_counts:assign and stock:adjust, the module on). It had no gate, so
  // staff were sent to Start a count and refused. Core rather than
  // withContext, which this page keeps off its first paint; the module set is
  // the same request-cached read.
  const canStartCount = countStartAllowed({
    role: sessionCtx.role as Role,
    permissions: sessionCtx.permissions,
    cycleCountsEnabled: (await getModulesForRequest(sessionCtx.organizationId)).has('cycle_counts'),
  });

  // INSTANT MODE (AWAITED) — DEEP LINKS ONLY (see the streaming note
  // below for the default view). For a manager+ deep link at or under
  // INSTANT_MODE_MAX_ROWS this AWAITS the FULL Items dataset (every
  // status, every page — one cached loader read) so the table's SSR HTML
  // reflects the exact URL state, then searches/filters/sorts/paginates
  // locally with ZERO server round trips. The SAME pure derivation
  // (lib/inventory/instant-mode.ts) runs here for the empty-state
  // branches and inside the table's SSR pass. The DEFAULT view no longer
  // enters this branch (`!isDefaultView`): it paints the cached page-1
  // payload immediately and STREAMS this dataset instead (unawaited).
  //
  // Coverage boundary: only the view's own item type — a ?type=book|
  // asset|consumable|all deep link asks for rows the 'items' dataset
  // doesn't carry, so it takes the server path below unchanged. Staff/
  // viewer (useSharedCaches false), over-cap orgs (dataset === null)
  // and any loader failure also fall through — byte-identical to today.
  let instantData: {
    items: InventoryClientRow<InventoryListItemRow>[];
    placement: Record<string, InventoryPlacementLine[]>;
    lookups: InventoryListLookups;
    trends: Map<string, { qtySeries: number[]; moveSeries: number[] }>;
  } | null = null;

  // FIRST-ROWS-FIRST STREAMING (React 19 use()) — DEFAULT VIEW ONLY.
  // Instead of awaiting the full dataset pipeline before anything paints,
  // the default view server-renders immediately from the small cached
  // page-1 payload (the loadInventoryList branch below) and ships the
  // FULL instant dataset as an UNAWAITED promise (buildInstantAdoptedPayload,
  // attached to the final render). React streams that promise over the
  // same RSC response; the client table reads it with React.use() in an
  // invisible <InstantDatasetAdopter> and flips into instant mode (~<1s
  // later) with zero visual change: the cached rows ARE page 1 of the
  // default derivation because the loader PLANS them with it (the payload's
  // `firstPage`, which the table prints until the dataset lands). Until
  // 2026-10-05 the cache held a fixed 30-row slice while instant mode pages
  // group-aware, so the page re-shuffled half a second after every refresh.
  // The table instance is preserved (search box / selection survive). The
  // promise NEVER rejects: every failure resolves null → the table stays in
  // server mode on the planned page, with a note to refresh in place of its
  // pager (a fixed-slice page 2 would skip or repeat its rows). This
  // replaces the reverted effect+`.catch` handoff that crashed hydration
  // (recurring bug pattern #15).
  //
  // Deep links (any data-affecting param → !isDefaultView) keep the
  // AWAITED instant branch below so their SSR HTML reflects the exact URL
  // state; only the default view streams. isDefaultInventoryView must
  // therefore accept only URLs the table's derivation also reads as the
  // default view (?auto= is not one; page.first-paint.test.tsx probes them).
  const isDefaultView = isDefaultInventoryView(params, 'items');
  const awaitsInstantDataset = useSharedCaches && itemType === 'product' && !isDefaultView;

  // The server-mode render at the end needs the org's counting units
  // (see the WHOLE-DATASET note there), and nothing on the way feeds them,
  // so for every view that goes there directly the read starts now and
  // overlaps the rows instead of following them. A non-sports org pays
  // nothing either way; a sports org's one read leaves the serial chain.
  // The awaited instant branch resolves its own units (loadCountingUnits
  // over its dataset), so it starts nothing here. Never rejects (its own
  // try/catch returns {}); observed anyway, like savedViewsPromise.
  const countingUnitsPromise = awaitsInstantDataset ? null : loadCountingUnitsForOrg();
  countingUnitsPromise?.catch(() => {});

  if (awaitsInstantDataset) {
    // Data acquisition only in here — the JSX renders after the
    // try/catch (react-hooks/error-boundaries: a thrown render wouldn't
    // be caught here anyway). Any failure → instantData stays null →
    // the server path below runs unchanged.
    try {
      const [dataset, lookups, trendBuckets] = await Promise.all([
        tagged(
          'loadInventoryDataset',
          loadInventoryDataset(
            sessionCtx.organizationId,
            warehouseFilter ?? ALL_WAREHOUSES_KEY,
            'items',
          ),
        ),
        loadInventoryLookups(sessionCtx.organizationId),
        loadInventoryTrendBuckets(sessionCtx.organizationId),
      ]);
      if (dataset) {
        // Paths → signed URLs per request, through the same shared
        // 25-day per-path cache as every other list surface (never
        // inside the loader's cache — see the loader's header note).
        // payloadDiet (rank 5): thumb-only rows, master on demand —
        // identical to the streamed default-view payload so realtime
        // refreshes never flip the row shape (the same read columns too).
        const items = toInventoryClientRows(
          await resolveInventoryListImages(sessionCtx.organizationId, dataset.items, {
            payloadDiet: true,
          }),
        );
        instantData = {
          items,
          placement: dataset.placement,
          lookups,
          // Full-dataset trends from the org-wide buckets — pure CPU,
          // so every locally-derived page has its sparklines ready. A
          // flat, unmoved trend is left out, as on the streamed payload.
          trends: withoutFlatTrends(
            deriveInventoryTrends(
              items.map((i) => ({ id: i.id, quantityOnHand: i.quantity_on_hand })),
              trendBuckets,
            ),
            items,
          ),
        };
      }
    } catch (err) {
      console.warn('[inventory page] instant dataset unavailable, using server mode:', err);
    }
  }

  if (instantData) {
    const [savedViews, scope, noWarehouse] = await Promise.all([
      savedViewsPromise,
      scopePromise,
      noWarehousePromise,
    ]);
    const { items: instantItems, lookups } = instantData;
    // Sports counting units for whatever groups this dataset touches — ONE
    // batched, module-gated lookup that costs an org with no grouped rows
    // nothing at all (no group ids → no queries). Resolved over the WHOLE
    // dataset, not the current page, because instant mode paginates on the
    // client and any page can render.
    const productGroupUnits = await loadCountingUnits(instantItems.map((i) => i.group_id));
    // Server-side run of the client's exact derivation: keeps the rich
    // EmptyState branches (and the table's SSR HTML) identical to what
    // the server path would have shown for this URL.
    const derived = deriveInstantView(
      instantItems,
      instantStateFromPageParams(params),
      'items',
      PAGE_SIZE,
    );
    const emptyState = inventoryEmptyState({
      total: derived.total,
      params,
      lifecycleStatus,
      canCreate: canCreate && !noWarehouse,
      scope,
      filteredWarehouseName,
      // Instant mode holds the WHOLE dataset for this warehouse only, so the
      // count of matches elsewhere comes from the server, and only when the
      // filtered view is empty and the hint can answer it (no round trip for
      // a count the page would throw away).
      otherWarehouseMatches:
        derived.total === 0 && filteredWarehouseName && otherWarehouseHintApplies(params, 'items')
          ? await countMatchesInOtherWarehouses(sessionCtx.organizationId, params, 'items')
          : 0,
    });
    // A zero-result view is a FINISHED page, so it carries the performance
    // marker itself (the table, which carries it otherwise, never mounts here).
    if (emptyState) return <PerfUseful>{emptyState}</PerfUseful>;
    return (
      <InventoryTable
        // The derived page's rows: in instant mode the table reads the
        // dataset below, and `items` only stands in when there is none.
        // (Handing it the whole dataset again would send every row twice
        // now that the dataset travels packed.)
        items={derived.pageItems}
        total={derived.total}
        valueOnHand={derived.valueOnHand}
        lookups={{
          categories: new Map(
            lookups.categories.map((c) => [c.id, { name: c.name, color: c.color }]),
          ),
          locations: new Map(lookups.locations.map((l) => [l.id, { name: l.name }])),
          charters: charterCellLookup(lookups.charters, lookups.unlistedCharters),
        }}
        canCreate={canCreate && !noWarehouse}
        canSetPublicVisibility={canSetPublicVisibility}
        canUngroup={canUngroup}
        canUnlinkFamilies={canUnlinkFamilies}
        canRenameGroups={canRenameGroups}
        canStartOrder={canStartOrder}
        canExport={canExport}
        canEditItems={canUngroup}
        canDraftPos={canDraftPos}
        canStartCount={canStartCount}
        categories={lookups.categories.map((c) => ({ id: c.id, name: c.name }))}
        locations={lookups.locations}
        charters={lookups.charters}
        suppliers={lookups.suppliers}
        tags={lookups.tags}
        initialQuery={params.q}
        page={derived.page}
        pageSize={PAGE_SIZE}
        trends={instantData.trends}
        savedViews={savedViews}
        savedViewScope="inventory"
        activeWarehouseId={warehouseFilter}
        currentUserId={sessionCtx.userId}
        instant={{
          items: packInventoryClientRows(instantItems),
          placement: instantData.placement,
          view: 'items',
        }}
        productGroupUnits={productGroupUnits}
        initialView={initialView}
        emptyNote={scope ? scopedWarehouseMessage(scope) : null}
      />
    );
  }

  // COLD-CLICK FAST PATH: the exact default view (page 1, default sort,
  // no search/filters) is served from an org-keyed 60s cache that the
  // prewarm cron keeps warm. isDefaultInventoryView is mandatory — any
  // data-affecting param takes the live path unchanged. The warehouse-
  // filter cookie changes the data, so it's part of the cache key. A
  // loader failure falls through to the live path. This IS the default
  // view's first paint now: it renders the planned page 1 (payload.firstPage
  // carries its pager and footer numbers) and STREAMS the full instant
  // dataset behind it (instantPromise on the final render), instead of
  // blocking on the awaited dataset branch above.
  if (isDefaultView && useSharedCaches) {
    try {
      const payload = await loadInventoryList(
        sessionCtx.organizationId,
        warehouseFilter ?? ALL_WAREHOUSES_KEY,
        'items',
      );
      data = {
        // Cached rows carry image PATHS; the signed URLs are resolved
        // per request through the shared 25-day per-path cache (never
        // inside the loader's cache — see the loader's header note).
        items: await resolveInventoryListImages(sessionCtx.organizationId, payload.items),
        total: payload.total,
        valueOnHand: payload.valueOnHand,
        categories: payload.categories,
        locations: payload.locations,
        suppliers: payload.suppliers,
        tags: payload.tags,
        charters: payload.charters,
        unlistedCharters: payload.unlistedCharters,
        trends: new Map(Object.entries(payload.trends)),
        placementMap: new Map(Object.entries(payload.placement)),
        expectedCount: payload.expectedCount,
        firstPage: payload.firstPage,
      };
    } catch (err) {
      console.warn('[inventory page] cached default view unavailable, using live path:', err);
    }
  }
  // F11-6 step b: the default Items view past the web cap is read in pages (the live branch below), not from the
  // cached 30-row first slice. At or under the cap this never runs: the cached view is served as before.
  if (data && data.total > INSTANT_MODE_MAX_ROWS && itemType === 'product' && isKeysetSort(parseSort(params.sort))) {
    data = null;
  }

  if (!data) {
    // LIVE (filtered) branch. Only rows + placement + images actually
    // vary with the filters, so for manager+ with items:read (the SAME
    // gate as the cached default view) the filter-independent pieces —
    // the five lookup tables and the org-wide trend buckets — are read
    // from the org-shared caches instead of re-queried live. valueOnHand
    // deliberately stays live and mirrors the active filters: summed by
    // the plan's scan of the whole view (listPlanRows) when the page is
    // planned, else by list()'s scan beside the rows query. Staff/viewer
    // run EVERYTHING live through their RLS-scoped clients, the plan
    // included — useSharedCaches is false for them, so no cached branch
    // below is reachable.
    const [inventorySvc, imagesSvc] = await Promise.all([
      InventoryService.forCurrentUser(),
      ItemImagesService.forCurrentUser(),
    ]);

    const sort = parseSort(params.sort);
    const categoryIds = parseIdList(params.cat);
    const locationIds = parseIdList(params.loc);
    const charterIds = parseIdList(params.charter);
    const rack = typeof params.rack === 'string' ? params.rack : undefined;

    // Live lookups: the path staff/viewer ALWAYS take (identical
    // queries + mapping to the pre-split code), and the fallback for
    // manager+ when a shared-cache read fails.
    const fetchLiveLookups = async (): Promise<InventoryListLookups> => {
      const [categoriesSvc, locationsSvc, suppliersSvc, tagsSvc, chartersSvc] = await Promise.all([
        CategoriesService.forCurrentUser(),
        LocationsService.forCurrentUser(),
        SuppliersService.forCurrentUser(),
        TagsService.forCurrentUser(),
        ChartersService.forCurrentUser(),
      ]);
      const [categories, locations, suppliers, tags, charters, unlistedCharters] =
        await Promise.all([
          tagged('categoriesSvc.list', categoriesSvc.list()),
          tagged('locationsSvc.list', locationsSvc.list({ sitesOnly: true })),
          tagged('suppliersSvc.list', suppliersSvc.listForLookups()),
          tagged('tagsSvc.list', tagsSvc.list()),
          tagged('chartersSvc.list', chartersSvc.list()),
          // Names only, for the Charter cell: an archived charter's records (B97).
          readCharterCellLabels(
            () => chartersSvc.listLabels({ exceptActive: true }),
            'inventory.charter_cell_labels',
          ),
        ]);
      return {
        categories: categories.map((c) => ({
          id: c.id as string,
          name: c.name as string,
          color: (c.color as string | null) ?? null,
        })),
        locations: locations.map((l) => ({ id: l.id as string, name: l.name as string })),
        suppliers: suppliers.map((s) => ({ id: s.id as string, name: s.name as string })),
        tags: tags.map((t) => ({ id: t.id, name: t.name, color: t.color })),
        charters: charters.map((c) => ({ id: c.id, name: c.name, code: c.code ?? null })),
        unlistedCharters: unlistedCharters.flatMap((c) =>
          c.status === 'active' ? [] : [{ ...c, status: c.status }],
        ),
      };
    };

    const viewFilters = {
      q: params.q,
      // The Expected view spans lifecycles (mirrors mobile's
      // listStatusPredicate lifecycle:null) so a flagged item someone
      // manually archived is still reachable there — it is excluded
      // from the Archived view by the awaiting_first_receipt=false
      // default, which would otherwise make it unreachable anywhere.
      status: params.expected === '1' ? ('all' as const) : lifecycleStatus,
      lowStock: params.stock === 'low',
      outOfStock: params.stock === 'out',
      autoArchived: params.auto === '1',
      expected: params.expected === '1',
      itemType,
      warehouseId: warehouseFilter,
      categoryIds,
      locationIds,
      charterIds,
      rack,
      sort,
    };
    // Phase 2 of the grouping brief (owner 2026-10-11): plan this page
    // group-aware over the WHOLE filtered view, the rule managers' instant mode
    // pages with, so a size run, a SKU family or a display group whose records
    // sort far apart is never split across a staff member's pages (the
    // reported XS alone on page 2). Both reads go through the caller's own
    // client; the memberships also serve the page's rows below. Over the
    // instant-mode cap (or if the scan fails) the page keeps its fixed slices.
    const {
      plannedPage,
      totals: planTotals,
      displayGroups: orgDisplayGroups,
      overCap,
    } = await planLivePage({
      inventorySvc,
      viewFilters,
      sort,
      page,
      pageSize: PAGE_SIZE,
      view: 'items',
      client: createClient(),
      organizationId: sessionCtx.organizationId,
      logLabel: '[inventory page]',
      tag: tagged,
      // ?group= (B5): the page that draws that group's header, when it forms.
      revealGroupId: parseRevealGroupParam(params.group),
    });

    // F11-6 step b: the Items view is past the web cap (the plan answered "bigger than a plan covers", not a
    // failed scan) in a sort the paged read offers: read its first page by the database function, with the
    // member's own client. null when the function is missing or the read fails: the page keeps today's fixed
    // slices, with one log line and nothing shown to the person.
    const keyset =
      overCap && itemType === 'product' && isKeysetSort(sort) && !plannedPage
        ? await tryKeysetFirstPage({
            getCtx: withContext,
            inventorySvc,
            imagesSvc,
            viewFilters,
            view: 'items',
            sort,
            logLabel: '[inventory page]',
          })
        : null;

    const [inventory, expectedCountLive, lookups, trendBuckets] = await Promise.all([
      plannedPage && planTotals
        ? tagged(
            'inventorySvc.list',
            readPlannedPage(inventorySvc, viewFilters, plannedPage.pageIds, planTotals),
          )
        : keyset
          ? // The rows are the paged read's; this one read is for the whole list's value footer only.
            tagged(
              'inventorySvc.list',
              inventorySvc
                .list({ ...viewFilters, limit: 1, offset: 0 })
                .then((r) => ({ ...r, items: [] as typeof r.items, total: keyset.total })),
            )
        : tagged(
            'inventorySvc.list',
            inventorySvc.list({
              ...viewFilters,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
              // The placement columns add holdings up next to on hand, so they
              // need the stock a staff member or viewer cannot see (0371).
              withElsewhere: true,
            }),
          ),
      // Expected-chip badge count (mig 0277) — one HEAD count on the
      // 0277 partial index, in parallel with the rows query. Carries the
      // page's active q/cat/loc/charter/rack filters so the badge N
      // matches the rows the chip's view would list. NEVER fails the
      // page: the chip degrades to hidden on error.
      tagged(
        'inventorySvc.countExpected',
        inventorySvc.countExpected({
          itemType,
          warehouseId: warehouseFilter,
          q: params.q,
          categoryIds,
          locationIds,
          charterIds,
          rack,
        }),
      ).catch(() => 0),
      useSharedCaches
        ? loadInventoryLookups(sessionCtx.organizationId).catch((err: unknown) => {
            console.warn('[inventory page] cached lookups unavailable, using live path:', err);
            return fetchLiveLookups();
          })
        : fetchLiveLookups(),
      useSharedCaches
        ? loadInventoryTrendBuckets(sessionCtx.organizationId).catch((err: unknown) => {
            console.warn(
              '[inventory page] cached trend buckets unavailable, using live path:',
              err,
            );
            return null;
          })
        : Promise.resolve(null),
    ]);

    // Per-row trends + primary images both depend on the resolved item
    // list, but they're independent of each other — run them in parallel.
    //   trends    → 14-day sparkline data. With warm shared buckets this
    //               is pure CPU (deriveInventoryTrends — the same math
    //               getItemTrends runs); otherwise 1 round trip via
    //               stock_movements, exactly as before.
    //   imagesById → primary photo signed URL per item (1 select + 1 batch
    //                createSignedUrls; falls back to custom_fields.thumbnail_url
    //                stashed by the bulk-ISBN importer for legacy books).
    const itemIdList = inventory.items.map((i) => i.id);
    const trendInputs = inventory.items.map((i) => ({
      id: i.id,
      quantityOnHand: i.quantity_on_hand,
    }));
    const [trends, imagesById, placementMap, displayGroups] = await Promise.all([
      trendBuckets
        ? Promise.resolve(deriveInventoryTrends(trendInputs, trendBuckets))
        : tagged('getItemTrends', getItemTrends(trendInputs)),
      tagged(
        'imagesSvc.primaryImagesWithThumbsForItems',
        // Richer shape than primaryImagesForItems — also returns the
        // 200px thumb signed URL (when the row has one — 0122 onward)
        // and the inline LQIP base64 for next/image's blurDataURL.
        imagesSvc.primaryImagesWithThumbsForItems(itemIdList),
      ),
      // Per-(item, location) holdings so the list shows ONE LINE PER RACK.
      tagged('inventorySvc.placementBreakdown', inventorySvc.placementBreakdown(itemIdList)),
      // Group selected (0400): the page's records' display groups, through
      // the caller's own client (RLS): read above with the plan, or, in an
      // organization with more memberships than one request carries and no
      // plan, the page's own records' (100 ids per request). Never fails the
      // page: a failed read renders the records ungrouped.
      orgDisplayGroups
        ? Promise.resolve(orgDisplayGroups)
        : tagged(
            'displayGroups.byItemIds',
            readDisplayGroupsByItemIds(createClient(), sessionCtx.organizationId, itemIdList),
          ),
    ]);
    const itemsWithImages = inventory.items.map((i) => {
      const cf = (i as { custom_fields?: Record<string, unknown> | null }).custom_fields;
      const cfThumb =
        cf && typeof cf === 'object' && typeof cf.thumbnail_url === 'string'
          ? (cf.thumbnail_url as string)
          : null;
      const img = imagesById.get(i.id);
      return {
        ...i,
        // master URL (hover preview prefetch + lightbox still use this)
        image_url: img?.url ?? cfThumb ?? null,
        // pre-resized 200px thumb URL when available; rows pre-dating
        // 0122 fall back to image_url at the rendering site.
        image_thumb_url: img?.thumbUrl ?? null,
        // base64 LQIP for next/image's blurDataURL; null pre-0122.
        image_lqip: img?.lqip ?? null,
        ...displayGroupFields(displayGroups.get(i.id)),
      };
    });

    data = {
      items: itemsWithImages,
      total: inventory.total,
      valueOnHand: inventory.valueOnHand,
      ...lookups,
      trends,
      placementMap,
      expectedCount: expectedCountLive,
      elsewhereUnavailable: inventory.elsewhereUnavailable || (keyset?.elsewhereUnavailable ?? false),
      plannedPage,
      paged: keyset
        ? {
            rows: keyset.rows,
            info: makePagedReadInfo({
              view: 'items',
              sort: sort as KeysetSort,
              answer: keyset,
              warehouseId: warehouseFilter,
              filters: {
                q: viewFilters.q,
                status: viewFilters.status,
                stock: viewFilters.lowStock ? 'low' : viewFilters.outOfStock ? 'out' : null,
                autoArchived: viewFilters.autoArchived,
                expected: viewFilters.expected,
                categoryIds: categoryIds.length ? categoryIds : undefined,
                locationIds: locationIds.length ? locationIds : undefined,
                charterIds: charterIds.length ? charterIds : undefined,
                rack,
              },
            }),
          }
        : null,
    };
    if (keyset) {
      for (const [id, t] of Object.entries(keyset.trends)) data.trends.set(id, t);
    }
  }

  const [savedViews, scope, noWarehouse] = await Promise.all([
    savedViewsPromise,
    scopePromise,
    noWarehousePromise,
  ]);
  // Only the columns the table reads (lib/inventory/client-row.ts), the same
  // shape the instant dataset carries.
  const itemsWithImages = toInventoryClientRows(data.items);
  const placementMap = data.placementMap;

  // ONE LINE PER RACK: expand each item into a row per holding location. The
  // Chromebook placed 250→1-A and 250→2-C becomes two rows, and for a staff
  // member or viewer the stock in warehouses they cannot see is one more
  // row, counted and never named (0371), so an item's rows add up to its on
  // hand. See expandPlacementRows.
  const placementRows = (data.paged?.rows as typeof itemsWithImages | undefined) ?? expandPlacementRows(itemsWithImages, placementMap);

  const lookups = {
    categories: new Map(data.categories.map((c) => [c.id, { name: c.name, color: c.color }])),
    locations: new Map(data.locations.map((l) => [l.id, { name: l.name }])),
    charters: charterCellLookup(data.charters, data.unlistedCharters),
  };

  const emptyState = inventoryEmptyState({
    total: data.total,
    params,
    lifecycleStatus,
    canCreate: canCreate && !noWarehouse,
    scope,
    filteredWarehouseName,
    otherWarehouseMatches:
      data.total === 0 && filteredWarehouseName && otherWarehouseHintApplies(params, 'items')
        ? await countMatchesInOtherWarehouses(sessionCtx.organizationId, params, 'items')
        : 0,
  });
  // Same as the instant branch: the zero-result view carries its own marker.
  if (emptyState) return <PerfUseful>{emptyState}</PerfUseful>;

  // FIRST-ROWS-FIRST STREAMING: on the DEFAULT manager+ Items view, ship
  // the full instant dataset as an UNAWAITED promise alongside the page-1
  // render above. React streams it over the same RSC
  // response; the client table reads it with React.use() and flips into
  // instant mode without blocking this first paint. Created AFTER the
  // empty-state return so an empty org never spins up the loader.
  // Everyone else — staff/viewer (no shared caches), non-product/deep
  // links (took the awaited `instant` branch or need the live path) —
  // gets undefined and stays byte-identical to today. undefined is passed
  // explicitly so the prop is inert.
  const instantPromise =
    isDefaultView && useSharedCaches && itemType === 'product' && !data.paged
      ? buildInstantAdoptedPayload(sessionCtx.organizationId, warehouseFilter ?? ALL_WAREHOUSES_KEY)
      : undefined;

  // WHOLE-DATASET counting units, exactly like the instant branch above — by
  // ORG rather than by row id, because this branch does not hold the dataset.
  //
  // This branch renders one page, but this view also STREAMS the full dataset
  // (instantPromise) and the client then paginates it locally, so units derived
  // from that page's rows went missing on every page after the first: a size-run
  // header that should read "52 pairs total" fell back to a bare count as soon
  // as the user paged. Resolving what the ORG's groups define cannot be wrong
  // for any page the client renders, and it keeps the instant branch's cost
  // posture — a non-sports org pays nothing (module set off the request-cached
  // context, no round trip), a sports org pays one column-only read. Started
  // before the rows (countingUnitsPromise); the fallback covers an awaited
  // instant branch that fell through (over-cap org or loader failure).
  const productGroupUnits = await (countingUnitsPromise ?? loadCountingUnitsForOrg());

  const table = (
    <InventoryTable
      items={placementRows}
      total={data.total}
      valueOnHand={data.valueOnHand}
      lookups={lookups}
      canCreate={canCreate && !noWarehouse}
      canSetPublicVisibility={canSetPublicVisibility}
      canUngroup={canUngroup}
      canUnlinkFamilies={canUnlinkFamilies}
      canRenameGroups={canRenameGroups}
      canStartOrder={canStartOrder}
      canExport={canExport}
      canEditItems={canUngroup}
      canDraftPos={canDraftPos}
      canStartCount={canStartCount}
      categories={data.categories.map((c) => ({ id: c.id, name: c.name }))}
      locations={data.locations}
      charters={data.charters}
      suppliers={data.suppliers}
      tags={data.tags}
      initialQuery={params.q}
      // The page the plan holds: ?group= (B5) can plan another page than
      // ?page= asked for, and the plan clamps a page past the end.
      page={data.plannedPage?.page ?? page}
      pageSize={PAGE_SIZE}
      trends={data.trends}
      savedViews={savedViews}
      savedViewScope="inventory"
      activeWarehouseId={warehouseFilter}
      currentUserId={sessionCtx.userId}
      instantPromise={data.paged ? undefined : instantPromise}
      pagedRead={data.paged?.info ?? null}
      // The planned page 1's pager + footer numbers, for exactly the view
      // that streams the dataset behind its first paint (the cached default
      // view; null over the instant cap). Everyone else: server mode as before.
      firstPage={instantPromise ? data.firstPage : undefined}
      plannedPage={data.plannedPage ?? null}
      expectedCount={data.expectedCount}
      productGroupUnits={productGroupUnits}
      initialView={initialView}
      // A staff member's or viewer's warehouse scope, added to the table's own
      // empty messages as the page's empty states add it (withScope).
      emptyNote={scope ? scopedWarehouseMessage(scope) : null}
    />
  );
  // Never the partial figures presented as complete: when the stock in other
  // warehouses could not be read, the page says so above the table (0371).
  return (
    <ElsewhereUnavailableNotice unavailable={data.elsewhereUnavailable}>
      {table}
    </ElsewhereUnavailableNotice>
  );
}

/**
 * The zero-result EmptyStates, shared VERBATIM by the instant and server
 * branches (extracted, not duplicated, so the two modes can't drift).
 * `total` is the current view's filtered total — the server branch passes
 * InventoryService.list()'s count, the instant branch the local
 * derivation's (same semantics by the instant-mode parity contract).
 * Returns null when the table should render, which it does for every view a
 * filter or a search narrows (listFilterActive): the table's empty area keeps
 * the filter bar, the active chips and "Clear all filters", as when the same
 * filter is set in the app, and says what this page said for a search, a
 * stock view or the Expected chip on its own (listEmptyMessage, with the
 * warehouse-scope sentence the table is handed as emptyNote), or "No items
 * match your filters." when more than one narrows the list.
 */
function inventoryEmptyState({
  total,
  params,
  lifecycleStatus,
  canCreate,
  scope,
  filteredWarehouseName,
  otherWarehouseMatches,
}: {
  total: number;
  params: InventorySearchParams;
  lifecycleStatus: 'archived' | 'discontinued' | 'all' | 'active';
  canCreate: boolean;
  /** Warehouse scope for staff/viewer (null for all-access roles). Its line
   *  is appended to every zero-result description so a scoped user never
   *  mistakes "narrowed to your warehouse" for "the org is empty". */
  scope?: WarehouseScope | null;
  /** The warehouse this VIEW is filtered to, when the visitor chose one. */
  filteredWarehouseName?: string | null;
  /** How many rows the same query matches in the OTHER warehouses. */
  otherWarehouseMatches?: number;
}) {
  if (total !== 0) return null;
  // FIRST: the warehouse access lookup failed. The list is empty BECAUSE of
  // that (a scoped user with an unreadable answer is narrowed to nothing), so
  // "No items yet" and "no assigned warehouses" would both be false, and the
  // second sends the staffer to an admin to fix access that is fine. What
  // helps is to say it did not load and that a reload retries it.
  if (scope?.unreadable) {
    return (
      <EmptyState
        icon={Boxes}
        title="Couldn't load your warehouse access"
        description="Your items can't be listed without it. Refresh the page to try again."
      />
    );
  }
  const scopedNote = scope ? scopedWarehouseMessage(scope) : null;
  // Next, before every other branch: if the only reason this view is empty is the
  // warehouse filter, say so and offer the way out. Without this the page says
  // "no items match" while the item sits in another warehouse, and the phone —
  // which keeps its own warehouse scope — still lists it. The two platforms
  // then disagree with nothing on screen to explain why. Only when the search
  // is the view's one filter, if it has any, on the Active view or All: the
  // count elsewhere applies the search and nothing else, to active records, so
  // with a Category, a stock view or any other filter on it would count records
  // that filter leaves out, and the page would hide the filter that emptied the
  // view (the table below keeps it); see otherWarehouseHintApplies.
  if (
    filteredWarehouseName &&
    (otherWarehouseMatches ?? 0) > 0 &&
    otherWarehouseHintApplies(params, 'items')
  ) {
    const n = otherWarehouseMatches as number;
    return (
      <EmptyState
        icon={Boxes}
        title={`Nothing here in ${filteredWarehouseName}`}
        description={`${n === 1 ? '1 item matches' : `${n} items match`} in your other warehouses. This view is filtered to ${filteredWarehouseName}.`}
        action={<ClearWarehouseFilterButton label="Search all warehouses" />}
      />
    );
  }
  // A filter or a search that leaves nothing is the table's own no-match
  // state, never a page-level one (grouping walk 2026-10-20, W4 no-match):
  // the table keeps the search box, the filters, the stock views and the
  // chips, the active ones marked, and "Clear all filters", so the filter
  // can be seen and undone. It is what the app shows the moment the same
  // filter is set in instant mode, so a reload, a pasted address, staff and
  // viewers (server mode) now show it too. This used to fall through to
  // "No items yet" with an offer to add a first item whenever the view had
  // no search, stock view or Auto-archived only chip, and a search, a stock
  // view or the Expected chip each had a page-level state without the bar:
  // their words ("No items match your search", "No low-stock items", "Nothing
  // is out of stock", "No expected items") are the table's now, unchanged.
  // An Asset, Consumable or Book type (?type=, which a saved view keeps) is a
  // narrowing too: the table shows it as a chip that drops it.
  if (listFilterActive(params) || itemsTypeNarrowing(params.type)) return null;
  // Append the warehouse-scoping explanation (when present) to whichever
  // branch fires — one place, so no branch can forget it.
  const withScope = (description: string): string =>
    scopedNote ? `${description} ${scopedNote}` : description;
  // The Archived view with nothing archived (no filter on it: see above).
  if (lifecycleStatus === 'archived') {
    return (
      <EmptyState
        icon={Boxes}
        title="No archived items"
        description={withScope('Nothing here yet. Items you archive will show up in this view.')}
        cta={{ label: 'Back to active items', href: '/dashboard/inventory' }}
      />
    );
  }
  // A member with no assigned warehouse reads nothing: "No items have been
  // added to this organization" and "Add your first item" would both be false
  // for them, so the access line stands alone and no add button is offered
  // (N18).
  if (scope && !scope.hasAllAccess && !scope.namesUnreadable && scope.warehouseNames.length === 0) {
    return (
      <>
        <TourSampleItem />
        <EmptyState icon={Boxes} title="No items yet" description={scopedNote ?? ''} />
      </>
    );
  }
  // The list itself is empty and nothing filters it.
  return (
    <>
      {/* Renders only while the Items tour runs — gives its "here's a
          row" step a labeled example to spotlight on a brand-new org. */}
      <TourSampleItem />
      <EmptyState
        icon={Boxes}
        title="No items yet"
        description={withScope(
          canCreate
            ? 'Add your first item to start tracking stock, locations, and movements.'
            : 'No items have been added to this organization yet.',
        )}
        cta={
          canCreate ? { label: 'Add your first item', href: '/dashboard/inventory/new' } : undefined
        }
      />
    </>
  );
}
