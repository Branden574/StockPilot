import type { Metadata } from 'next';
import { BookOpen } from 'lucide-react';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Books' };

import { checkModuleAccess } from '@/lib/modules/module-gate';
import { ModuleUnavailable } from '@/components/dashboard/module-unavailable';
import { BackfillCoversButton } from '@/components/books/backfill-covers-button';
import { RefreshBookPricesButton } from '@/components/inventory/refresh-book-prices-button';
import { ArchiveViewToggle } from '@/components/ui/archive-view-toggle';
import { EmptyState } from '@/components/ui/empty-state';
import { BooksInventoryTable } from '@/components/books/books-inventory-table';
import { INVENTORY_VIEW_COOKIES, parseInventoryView } from '@/components/inventory/inventory-grid';
import { PageHeader } from '@/components/patterns/page-header';
import { PerfUseful } from '@/components/perf/perf-useful';
import { RackFilterDropdown } from '@/components/inventory/rack-filter-dropdown';
import { Button } from '@/components/ui/button';
import { can, countStartAllowed, isManagerOrAbove, type Role } from '@stockpilot/core';
import { ElsewhereUnavailableNotice } from '@/components/inventory/elsewhere-unavailable-notice';
import { ClearWarehouseFilterButton } from '@/components/inventory/clear-warehouse-filter-button';
import {
  deriveInstantView,
  instantStateFromPageParams,
  parseRevealGroupParam,
  type PlannedServerPage,
  INSTANT_MODE_MAX_ROWS,
} from '@/lib/inventory/instant-mode';
import { isKeysetSort, makePagedReadInfo, type KeysetSort, type PagedReadInfo } from '@/lib/inventory/keyset-read';
import { tryKeysetFirstPage } from '@/server/services/lib/keyset-page';
import { listFilterActive, otherWarehouseHintApplies } from '@/lib/inventory/list-filter-active';
import {
  packInventoryClientRows,
  toInventoryClientRows,
  withoutFlatTrends,
  type InventoryClientRow,
} from '@/lib/inventory/client-row';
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
} from '@/server/loaders/inventory-list';
import { CategoriesService } from '@/server/services/categories';
import { charterCellLookup } from '@/lib/charter-display';
import { ChartersService } from '@/server/services/charters';
import { readCharterCellLabels } from '@/server/services/lib/unoffered-choices';
import { InventoryService } from '@/server/services/inventory';
import { createClient } from '@/lib/supabase/server';
import { ItemImagesService } from '@/server/services/item-images';
import {
  displayGroupFields,
  readDisplayGroupsByItemIds,
} from '@/server/services/lib/display-groups';
import { countMatchesInOtherWarehouses } from '@/server/services/lib/other-warehouse-matches';
import { planLivePage, readPlannedPage } from '@/server/services/lib/planned-page';
import { LocationsService } from '@/server/services/locations';
import { getItemTrends } from '@/server/services/movements';
import { SavedViewsService } from '@/server/services/saved-views';
import { SuppliersService } from '@/server/services/suppliers';
import { TagsService } from '@/server/services/tags';
import { requireOrgContext } from '@/lib/auth/session';
import { hasNoWarehouseToAddTo } from '@/lib/inventory/no-warehouse-to-add-to';
import { withContext } from '@/server/services/context';
import { effectiveNavLabel } from '@/lib/nav-labels';
import { ReadFailedPanel } from '@/components/patterns/read-failed-panel';
import { readInPage } from '@/lib/dashboard/in-page-read';
import { getActiveWarehouseFilter } from '@/lib/warehouse-filter';
import { getWarehousesForRequest } from '@/lib/dashboard/request-cache';

// The Liquid Glass list composition (Items.dc.html, Books.dc.html): every rule
// is scoped to this page's [data-glass-page] root and to glass, so classic
// never matches it (styles/liquid-glass/glass-scope.guard.test.ts).
import '@/styles/liquid-glass/pages/items.css';

// Lowered 50 → 30 in line with the inventory page. Book covers
// average noticeably larger than item thumbnails (more variety of
// remote sources, less cached on Vercel's image optimizer), so the
// load-weight savings are even more pronounced here.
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

type BooksSearchParams = {
  q?: string;
  status?: string;
  stock?: string;
  /** '1' narrows the Archived view to system-archived rows only (Task 8's
   *  "Auto-archived only" filter chip). */
  auto?: string;
  /** '1' = the "Expected" chip view (mig 0277): ONLY books auto-created
   *  from inbound POs that have never received stock. The default view
   *  excludes those rows entirely. */
  expected?: string;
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

export default async function BooksPage({
  searchParams,
}: {
  searchParams: Promise<BooksSearchParams>;
}) {
  // Both gates read the one request-cached module set (no round trip of their
  // own). They used to be two module_enabled RPCs awaited one after the other
  // before the header, two serial chances at a 1-8 s Supabase stall (3-5% of
  // calls on weekday daytimes, measured 2026-09-22). Asked together, with the
  // search params, so even a slow set read is waited for once. The books gate
  // still decides before any book is read: nothing below starts until it has
  // answered.
  // Phase 6: price_tracking gates the bulk price-refresh action. When OFF, the
  // button never renders and the page is identical to before.
  //
  // The service context starts NOW, beside the gate, not after it. Everything
  // below that reads (saved views, racks, the live list) goes through
  // withContext, which asks GoTrue for the MFA factors while the context RPC
  // runs; started only after the gate, that request waited for the gate's own
  // round trip, one Supabase level more than the Items page on every soft
  // navigation. It reads no book, so the gate still decides before any book is
  // read. Request-cached: the reads below get this same promise. Observed here
  // because a gate that says no returns before anything awaits it.
  const contextStarted = withContext();
  contextStarted.catch(() => {});
  // Ungroup anything (owner 2026-10-12): the sports gate joins them, for
  // Ungroup on a size family (request-cached, no round trip of its own). So
  // does Cycle Counts, for the bulk bar's Cycle count (B42).
  const [
    moduleAccess,
    { enabled: priceTrackingEnabled },
    { enabled: sportsEnabled },
    { enabled: cycleCountsEnabled },
    { enabled: purchaseOrdersEnabled },
    params,
  ] = await Promise.all([
    checkModuleAccess('books'),
    checkModuleAccess('price_tracking'),
    checkModuleAccess('sports'),
    checkModuleAccess('cycle_counts'),
    checkModuleAccess('purchase_orders'),
    searchParams,
  ]);
  if (!moduleAccess.enabled) {
    return <ModuleUnavailable moduleId="books" access={moduleAccess} />;
  }
  // The page asks what its sidebar entry asks (items:read) before any rack,
  // saved view or book is read: a member without it is sent to the dashboard.
  // The context is request-cached, and the service context started above is
  // already on its way, so the question adds no round trip.
  if (!can(await requireOrgContext(), 'items:read')) redirect('/dashboard');

  const lifecycleStatus =
    params.status === 'archived' ||
    params.status === 'discontinued' ||
    params.status === 'all' ||
    params.status === 'active'
      ? params.status
      : 'active';

  // Chrome-only dependencies: the request-cached auth context (fast — already
  // resolved by the dashboard layout) gates the create/import buttons, and the
  // rack list feeds the toolbar dropdown. The heading inherits a per-org nav
  // rename (Settings → Navigation) off the request-cached org row — no extra
  // fetch. The racks RPC is CHAINED INSIDE the Promise.all (not awaited after
  // it) so the toolbar chrome never waits an extra sequential DB round trip —
  // same fix as the Items page (cold-start plan rank 2). withContext is
  // request-cached, so the chain adds no duplicate auth work.
  //
  // The TABLE (book list + trends + covers) starts in the same Promise.all,
  // for the reason the Items page gives: as a child Server Component it only
  // began after this function returned, i.e. after the racks RPC, so every
  // row read queued behind one more Supabase round trip. Called here, the
  // page (one reveal, see ONE REVEAL) waits for the slower of header and
  // table instead of their sum.
  //
  // A FAILED READ IS THE PAGE'S OWN STATE (N152), as on the Items page: the
  // racks and the table each answer through readInPage, so a failure shows the
  // title and header with "We couldn't load books" and Try again instead of
  // the dashboard's crash card. The shell's fail-closed read, a refusal, an
  // ended session and a redirect are still thrown (readInPage).
  const [sessionCtx, heading, racksRead, tableRead, noWarehouse] = await Promise.all([
    requireOrgContext(),
    effectiveNavLabel('/dashboard/books', 'Books'),
    readInPage(
      'dashboard.books.racks',
      InventoryService.forCurrentUser().then((svc) => svc.listDistinctRacks({ scope: 'books' })),
    ),
    readInPage(
      'dashboard.books.list',
      booksTableSection({
        params,
        lifecycleStatus,
        sportsEnabled,
        cycleCountsEnabled,
        purchaseOrdersEnabled,
      }),
    ),
    hasNoWarehouseToAddTo(),
  ]);
  const racks = racksRead.ok ? racksRead.value : [];

  const canCreate = can(sessionCtx, 'items:create');
  // A staff member with no warehouse cannot add a book either (B96), as on the
  // Items page: the pages behind New book and Bulk ISBN import only say so.
  const canAdd = canCreate && !noWarehouse;
  return (
    // The page box every redesigned dashboard page shares (max 1320, 28 / 32
    // / 64 padding, 16 px gutters on a phone; the route skeleton draws it too).
    <div
      className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8 sm:pt-7"
      data-glass-page="books"
    >
      <PageHeader
        title={heading}
        subline={
          lifecycleStatus === 'archived'
            ? ARCHIVED_SUBLINE
            : 'Books are tracked separately here but still count toward total inventory value, low stock, and out of stock on the overview.'
        }
        // In the order they always sat: the view toggle, the rack filter, then
        // (creators, outside the Archived view) Backfill covers, Refresh book
        // prices and Bulk ISBN import, with + New book last as the page's one
        // accent action.
        actions={
          <>
            {/* Same status-param toggle the Inventory page uses; books
                accept the same lifecycleStatus filter. Active drops the
                "Auto-archived only" chip (?auto=1), as on Items. */}
            <ArchiveViewToggle
              paramName="status"
              view={lifecycleStatus === 'archived' ? 'archived' : 'active'}
              archivedOnlyParams={['auto']}
            />
            <RackFilterDropdown racks={racks} />
            {canCreate && lifecycleStatus !== 'archived' && (
              <>
                <BackfillCoversButton />
                {priceTrackingEnabled && <RefreshBookPricesButton />}
                {canAdd && (
                  <Button asChild variant="outline">
                    <Link href="/dashboard/books/import">Bulk ISBN import</Link>
                  </Button>
                )}
              </>
            )}
          </>
        }
        primaryAction={
          canAdd && lifecycleStatus !== 'archived' ? (
            <Button asChild variant="gradient">
              <Link href="/dashboard/books/new">+ New book</Link>
            </Button>
          ) : undefined
        }
      />

      {/* ONE REVEAL. The table used to sit in its own <Suspense> under
          loading.tsx, so React revealed twice: skeleton -> header with an inner
          table skeleton -> rows. React holds each Suspense reveal until 300 ms
          after the previous one (react-dom-client FALLBACK_THROTTLE_MS), so
          rows could not appear before ~skeleton + 600 ms however fast the
          server was: measured minimum 631-663 ms on Dashboard -> Books vs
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
        {racksRead.ok && tableRead.ok ? tableRead.value : <ReadFailedPanel what="books" />}
      </div>
    </div>
  );
}

/**
 * The Archived view's line under the title. It used to say "Restore one by
 * editing it and setting status to Active", but the book form has no status
 * field (CONFLICTS D5): the way back is the selection bar's Restore.
 */
const ARCHIVED_SUBLINE =
  'Books you archived. Select one and choose Restore to make it active again.';

/**
 * Data both acquisition paths (cached default view / live filtered
 * view) normalize into before the shared render tail below.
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
  /** ACTIVE books awaiting first receipt (mig 0277) — the "Expected"
   *  chip's count badge (server mode; instant mode derives locally). */
  expectedCount: number;
  /** Live (staff/viewer) path only: the stock-in-other-warehouses read failed
   *  (0371), so the rack figures cover the viewer's own warehouses only and
   *  the page says so. */
  elsewhereUnavailable?: boolean;
  /** Live path (staff, viewers, anyone within the cap): this page planned
   *  group-aware over the whole filtered view (Phase 2). null over the cap:
   *  fixed server slices. */
  plannedPage?: PlannedServerPage | null;
  /** F11-6 step b: the list is past the web cap and its first page was read by the paged read; the rows are
   *  already the table's rows and `items` is empty. Absent at or under the cap and when the paged read is not
   *  available: those views read exactly as before. */
  paged?: { rows: unknown[]; info: PagedReadInfo } | null;
};

/**
 * The table: book list + per-row trends/covers + filter lookups, or the
 * empty state. A plain async function, not a component, so the page can
 * start it inside its own Promise.all (see the note there): as a child
 * component it only began after the header's awaits. It runs in the same
 * request, so every React.cache()d helper it calls is shared with the page.
 */
async function booksTableSection({
  params,
  lifecycleStatus,
  sportsEnabled,
  cycleCountsEnabled,
  purchaseOrdersEnabled,
}: {
  params: BooksSearchParams;
  lifecycleStatus: 'archived' | 'discontinued' | 'all' | 'active';
  /** The sports module is on (Ungroup on a size family). */
  sportsEnabled: boolean;
  /** The Cycle Counts module is on (the bulk bar's Cycle count, B42). */
  cycleCountsEnabled: boolean;
  /** The Purchase orders module is on (the bulk bar's Create draft POs, B11). */
  purchaseOrdersEnabled: boolean;
}): Promise<ReactNode> {
  const page = Math.max(1, Number(params.page) || 1);
  // Saved views are strictly per-user — they never enter the shared
  // cache — and nothing else here feeds them, so the read starts before the
  // first await and overlaps either data path. forCurrentUser resolves auth
  // itself through withContext (RLS-scoped client).
  const savedViewsPromise = SavedViewsService.forCurrentUser().then((svc) => svc.list('books'));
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
  const initialView = parseInventoryView(cookieStore.get(INVENTORY_VIEW_COOKIES.books)?.value);

  let data: SectionData | null = null;

  // ONE role-class gate for every org-shared cache read on this page —
  // the full default-view payload below AND the filtered views' lookup/
  // trend reuse further down. Staff/viewer are user-scoped and NEVER
  // read a shared cache.
  const useSharedCaches = canUseSharedInventoryCaches(sessionCtx);

  const canCreate = can(sessionCtx, 'items:create');
  // No warehouse to add to (B96): read beside the data path, asked where the
  // empty state and the table are built. The context has resolved above, so it
  // never rejects; observed in case a branch throws before it is awaited.
  const noWarehousePromise = hasNoWarehouseToAddTo();
  noWarehousePromise.catch(() => {});
  // Public-catalog visibility (P3): spec requires books get the identical
  // bulk "Set public visibility" action; the server action re-asserts.
  const canSetPublicVisibility = can(sessionCtx, 'public_links:manage');
  // Ungroup (0399): the bulk bar offers it only to a viewer who can edit items.
  const canUngroup = can(sessionCtx, 'items:update');
  // Group selected (0400): a group's header offers Rename to a manager only
  // (apply_item_grouping refuses anyone else on the role alone, SEC-1).
  const canRenameGroups = canUngroup && isManagerOrAbove(sessionCtx.role as Role);
  // Ungroup anything (owner 2026-10-12): Ungroup also takes a record out of
  // its size family for a viewer who may unlink one (unlinkItems' gate:
  // sports:manage with the sports module on; the page asked the module gate
  // with the others).
  const canUnlinkFamilies = canUngroup && can(sessionCtx, 'sports:manage') && sportsEnabled;
  // Export (B68): only with items:export, which the export, its sample and export.csv check.
  const canExport = can(sessionCtx, 'items:export');
  // The bulk bar's Create draft POs (B11 part 4): what drafting asks
  // (PurchaseOrdersService.createDraftsFromItems), the Purchase orders module
  // with purchase_orders:manage and purchase_orders:read. The bar's edit
  // actions take canUngroup below: the same items:update.
  const canDraftPos =
    purchaseOrdersEnabled &&
    can(sessionCtx, 'purchase_orders:manage') &&
    can(sessionCtx, 'purchase_orders:read');
  // The bulk "Cycle count" shortcut (B42): only for someone who can start a
  // count, by the server's floors (core countStartAllowed: a manager with
  // cycle_counts:assign and stock:adjust, the module on). It had no gate, so
  // staff were sent to Start a count and refused.
  const canStartCount = countStartAllowed({
    role: sessionCtx.role as Role,
    permissions: sessionCtx.permissions,
    cycleCountsEnabled,
  });

  // "NOTHING HERE IN <WAREHOUSE>", as on the Items page (review of batch D,
  // 2026-10-20). The list and the instant dataset are narrowed to the
  // warehouse filter (the switcher's cookie, or a saved view's warehouse), and
  // when that alone left the view empty the page said "No books yet" and
  // offered to add a first book, with no filter bar and nothing naming the
  // warehouse. For an empty view the count elsewhere can answer (the search
  // alone, Active or All: otherWarehouseHintApplies), it asks how many books
  // match in the other warehouses and the warehouse's name, together and only
  // then, so a view with rows or another narrowing pays no round trip.
  const otherWarehouseHint = async (total: number): Promise<OtherWarehouseHint | null> => {
    if (total !== 0 || !warehouseFilter || !otherWarehouseHintApplies(params, 'books')) {
      return null;
    }
    const [warehouses, matches] = await Promise.all([
      getWarehousesForRequest(sessionCtx.organizationId),
      countMatchesInOtherWarehouses(sessionCtx.organizationId, params, 'books'),
    ]);
    const warehouseName = warehouses.find((w) => w.id === warehouseFilter)?.name ?? null;
    return warehouseName && matches > 0 ? { warehouseName, matches } : null;
  };

  // INSTANT MODE — same contract as the Items page: manager+ orgs at or
  // under INSTANT_MODE_MAX_ROWS get the FULL Books dataset and the
  // table derives search/filter/sort/status/stock/pagination locally
  // (zero server round trips; shallow URL sync). Deep links still
  // server-render correctly — the same pure derivation runs here for
  // the empty-state branches and in the table's SSR pass. Staff/viewer,
  // over-cap orgs (dataset === null) and loader failures fall through
  // byte-identical to today. (Books never split placement rows, so no
  // placement is passed.)
  let instantData: {
    items: InventoryClientRow<InventoryListItemRow>[];
    lookups: InventoryListLookups;
    trends: Map<string, { qtySeries: number[]; moveSeries: number[] }>;
  } | null = null;
  if (useSharedCaches) {
    // Data acquisition only in here — the JSX renders after the
    // try/catch (react-hooks/error-boundaries). Any failure →
    // instantData stays null → the server path below runs unchanged.
    try {
      const [dataset, lookups, trendBuckets] = await Promise.all([
        loadInventoryDataset(
          sessionCtx.organizationId,
          warehouseFilter ?? ALL_WAREHOUSES_KEY,
          'books',
        ),
        loadInventoryLookups(sessionCtx.organizationId),
        loadInventoryTrendBuckets(sessionCtx.organizationId),
      ]);
      if (dataset) {
        // Paths → signed URLs per request, through the same shared
        // 25-day per-path cache as every other list surface. A cover with a
        // thumb ships the thumb and its blur placeholder; the full-size cover
        // (hover preview and lightbox only) is fetched when hovered, as on
        // the Items page. Only the columns the table reads.
        const items = toInventoryClientRows(
          await resolveInventoryListImages(sessionCtx.organizationId, dataset.items, {
            payloadDiet: true,
            keepLqip: true,
          }),
        );
        instantData = {
          items,
          lookups,
          // Full-dataset trends from the org-wide buckets — pure CPU. A flat,
          // unmoved trend is left out: the table draws a row without one the
          // same way.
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
      console.warn('[books page] instant dataset unavailable, using server mode:', err);
    }
  }

  if (instantData) {
    const savedViews = await savedViewsPromise;
    const canAdd = canCreate && !(await noWarehousePromise);
    const { items: instantItems, lookups } = instantData;
    const derived = deriveInstantView(
      instantItems,
      instantStateFromPageParams(params),
      'books',
      PAGE_SIZE,
    );
    const emptyState = booksEmptyState({
      total: derived.total,
      params,
      lifecycleStatus,
      canCreate: canAdd,
      otherWarehouses: await otherWarehouseHint(derived.total),
    });
    // A zero-result view is a FINISHED page, so it carries the performance
    // marker itself. With rows, BooksInventoryTable -> InventoryTable carries it.
    if (emptyState) return <PerfUseful>{emptyState}</PerfUseful>;
    return (
      <BooksInventoryTable
        // The derived page's rows: in instant mode the table reads the
        // dataset below, and `items` only stands in when there is none.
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
        canCreate={canAdd}
        canSetPublicVisibility={canSetPublicVisibility}
        canUngroup={canUngroup}
        canUnlinkFamilies={canUnlinkFamilies}
        canRenameGroups={canRenameGroups}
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
        rowLinkPrefix="/dashboard/books"
        basePath="/dashboard/books"
        showBookFields
        page={derived.page}
        pageSize={PAGE_SIZE}
        trends={instantData.trends}
        savedViews={savedViews}
        savedViewScope="books"
        activeWarehouseId={warehouseFilter}
        currentUserId={sessionCtx.userId}
        instant={{ items: packInventoryClientRows(instantItems), view: 'books' }}
        initialView={initialView}
      />
    );
  }

  // COLD-CLICK FAST PATH — same contract as the Items page: only the
  // exact default view, keyed by the warehouse-filter cookie. Any
  // loader failure falls through to the live path. (The 'books' module
  // gate already ran in the page shell above.)
  if (isDefaultInventoryView(params, 'books') && useSharedCaches) {
    try {
      const payload = await loadInventoryList(
        sessionCtx.organizationId,
        warehouseFilter ?? ALL_WAREHOUSES_KEY,
        'books',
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
        expectedCount: payload.expectedCount,
      };
    } catch (err) {
      console.warn('[books page] cached default view unavailable, using live path:', err);
    }
  }
  // F11-6 step b: the default Books view past the web cap is read in pages (the live branch below), not from the
  // cached 30-row first slice. At or under the cap this never runs.
  if (data && data.total > INSTANT_MODE_MAX_ROWS && isKeysetSort(parseSort(params.sort))) {
    data = null;
  }

  if (!data) {
    // LIVE (filtered) branch — same hybrid as the Items page: rows +
    // covers always live; for manager+ with items:read the lookup
    // tables and org-wide trend buckets come from the org-shared
    // caches. valueOnHand stays live and mirrors the active filters (the
    // plan's scan of the whole view when the page is planned, else
    // list()'s scan beside the rows query). Staff/viewer run everything
    // live through their RLS-scoped clients, the plan included.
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
          categoriesSvc.list(),
          locationsSvc.list({ sitesOnly: true }),
          suppliersSvc.listForLookups(),
          tagsSvc.list(),
          chartersSvc.list(),
          // Names only, for the Charter cell: an archived charter's records (B97).
          readCharterCellLabels(
            () => chartersSvc.listLabels({ exceptActive: true }),
            'books.charter_cell_labels',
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
      // listStatusPredicate lifecycle:null) so a flagged book someone
      // manually archived is still reachable there — the Archived view
      // keeps excluding flagged rows via the default predicate.
      status: params.expected === '1' ? ('all' as const) : lifecycleStatus,
      lowStock: params.stock === 'low',
      outOfStock: params.stock === 'out',
      autoArchived: params.auto === '1',
      expected: params.expected === '1',
      warehouseId: warehouseFilter,
      itemType: 'book' as const,
      categoryIds,
      locationIds,
      charterIds,
      rack,
      sort,
    };
    // Phase 2 of the grouping brief: plan this page group-aware over the
    // whole filtered view (planned-page.ts), so a title on more than one rack
    // or a display group is never split across a staff member's pages. Books
    // build no size runs. Over the cap: fixed slices, as before.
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
      view: 'books',
      client: createClient(),
      organizationId: sessionCtx.organizationId,
      logLabel: '[books page]',
      // ?group= (B5): the page that draws that group's header, when it forms.
      revealGroupId: parseRevealGroupParam(params.group),
    });

    // F11-6 step b: past the web cap (the plan answered "bigger than a plan covers", not a failed scan), in a sort
    // the paged read offers: the first page comes from the database function, read with the member's own client.
    // null when the function is missing or the read fails: fixed slices as before, one log line, nothing shown.
    const keyset =
      overCap && isKeysetSort(sort) && !plannedPage
        ? await tryKeysetFirstPage({
            getCtx: withContext,
            inventorySvc,
            imagesSvc,
            viewFilters,
            view: 'books',
            sort,
            logLabel: '[books page]',
          })
        : null;

    const [inventory, expectedCountLive, lookups, trendBuckets] = await Promise.all([
      plannedPage && planTotals
        ? readPlannedPage(inventorySvc, viewFilters, plannedPage.pageIds, planTotals)
        : keyset
          ? // The rows are the paged read's; this one read is for the whole list's value footer only.
            inventorySvc
              .list({ ...viewFilters, limit: 1, offset: 0 })
              .then((r) => ({ ...r, items: [] as typeof r.items, total: keyset.total }))
        : inventorySvc.list({
            ...viewFilters,
            limit: PAGE_SIZE,
            offset: (page - 1) * PAGE_SIZE,
            // The rack cell names where a book is and says "+N in other
            // warehouses" for a staff member or viewer (0371).
            withElsewhere: true,
          }),
      // Expected-chip badge count (mig 0277) — one HEAD count on the
      // 0277 partial index, in parallel with the rows query. Carries the
      // page's active q/cat/loc/charter/rack filters so the badge N
      // matches the rows the chip's view would list. NEVER fails the
      // page: the chip degrades to hidden on error.
      inventorySvc
        .countExpected({
          itemType: 'book',
          warehouseId: warehouseFilter,
          q: params.q,
          categoryIds,
          locationIds,
          charterIds,
          rack,
        })
        .catch(() => 0),
      useSharedCaches
        ? loadInventoryLookups(sessionCtx.organizationId).catch((err: unknown) => {
            console.warn('[books page] cached lookups unavailable, using live path:', err);
            return fetchLiveLookups();
          })
        : fetchLiveLookups(),
      useSharedCaches
        ? loadInventoryTrendBuckets(sessionCtx.organizationId).catch((err: unknown) => {
            console.warn('[books page] cached trend buckets unavailable, using live path:', err);
            return null;
          })
        : Promise.resolve(null),
    ]);

    // Trends + primary images are independent — run in parallel.
    // trends: 14-day sparkline series — pure CPU when the shared
    //   buckets are warm (deriveInventoryTrends, same math as
    //   getItemTrends); otherwise 1 round trip, exactly as before.
    // imagesById: signed URLs (master + 200px thumb when available) +
    //   inline LQIP base64. Pre-0122 rows render the master with no
    //   blur placeholder via the fallbacks below.
    const trendInputs = inventory.items.map((i) => ({
      id: i.id,
      quantityOnHand: i.quantity_on_hand,
    }));
    const [trends, imagesById, displayGroups] = await Promise.all([
      trendBuckets
        ? Promise.resolve(deriveInventoryTrends(trendInputs, trendBuckets))
        : getItemTrends(trendInputs),
      imagesSvc.primaryImagesWithThumbsForItems(inventory.items.map((i) => i.id)),
      // Group selected (0400): the page's records' display groups, through
      // the caller's own client (RLS): read above with the plan, or, in an
      // organization with more memberships than one request carries and no
      // plan, the page's own records' (100 ids per request). Never fails the
      // page: a failed read renders the records ungrouped.
      orgDisplayGroups
        ? Promise.resolve(orgDisplayGroups)
        : readDisplayGroupsByItemIds(
            createClient(),
            sessionCtx.organizationId,
            inventory.items.map((i) => i.id),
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
        image_url: img?.url ?? cfThumb ?? null,
        image_thumb_url: img?.thumbUrl ?? null,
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
      expectedCount: expectedCountLive,
      elsewhereUnavailable: inventory.elsewhereUnavailable || (keyset?.elsewhereUnavailable ?? false),
      plannedPage,
      paged: keyset
        ? {
            rows: keyset.rows,
            info: makePagedReadInfo({
              view: 'books',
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

  const savedViews = await savedViewsPromise;
  // Only the columns the table reads (lib/inventory/client-row.ts), the same
  // shape the instant dataset carries.
  const itemsWithImages = toInventoryClientRows(data.items);
  const tableRows = (data.paged?.rows as typeof itemsWithImages | undefined) ?? itemsWithImages;

  const lookups = {
    categories: new Map(data.categories.map((c) => [c.id, { name: c.name, color: c.color }])),
    locations: new Map(data.locations.map((l) => [l.id, { name: l.name }])),
    charters: charterCellLookup(data.charters, data.unlistedCharters),
  };

  const canAdd = canCreate && !(await noWarehousePromise);
  const emptyState = booksEmptyState({
    total: data.total,
    params,
    lifecycleStatus,
    canCreate: canAdd,
    otherWarehouses: await otherWarehouseHint(data.total),
  });
  // Same as the instant branch: the zero-result view carries its own marker.
  if (emptyState) return <PerfUseful>{emptyState}</PerfUseful>;

  const table = (
    <BooksInventoryTable
      items={tableRows}
      total={data.total}
      valueOnHand={data.valueOnHand}
      lookups={lookups}
      canCreate={canAdd}
      canSetPublicVisibility={canSetPublicVisibility}
      canUngroup={canUngroup}
      canUnlinkFamilies={canUnlinkFamilies}
      canRenameGroups={canRenameGroups}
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
      rowLinkPrefix="/dashboard/books"
      basePath="/dashboard/books"
      showBookFields
      // The page the plan holds: ?group= (B5) can plan another page than
      // ?page= asked for, and the plan clamps a page past the end.
      page={data.plannedPage?.page ?? page}
      pageSize={PAGE_SIZE}
      trends={data.trends}
      savedViews={savedViews}
      savedViewScope="books"
      activeWarehouseId={warehouseFilter}
      currentUserId={sessionCtx.userId}
      plannedPage={data.plannedPage ?? null}
      pagedRead={data.paged?.info ?? null}
      expectedCount={data.expectedCount}
      initialView={initialView}
    />
  );
  // Never the partial rack figures presented as complete (0371).
  return (
    <ElsewhereUnavailableNotice unavailable={data.elsewhereUnavailable}>
      {table}
    </ElsewhereUnavailableNotice>
  );
}

/** The warehouse the view is filtered to, and how many books match in the others. */
type OtherWarehouseHint = { warehouseName: string; matches: number };

/**
 * The zero-result EmptyStates, shared VERBATIM by the instant and server
 * branches (extracted, not duplicated, so the two modes can't drift).
 * Returns null when the table should render, which it does for every view a
 * filter or a search narrows (listFilterActive), as on the Items page.
 */
function booksEmptyState({
  total,
  params,
  lifecycleStatus,
  canCreate,
  otherWarehouses,
}: {
  total: number;
  params: BooksSearchParams;
  lifecycleStatus: 'archived' | 'discontinued' | 'all' | 'active';
  canCreate: boolean;
  /** Set only when the warehouse filter alone emptied the view (see the page). */
  otherWarehouses?: OtherWarehouseHint | null;
}) {
  if (total !== 0) return null;
  // First, as on the Items page: the view is empty only because of the
  // warehouse filter, so say so and offer the way out, in the Items page's
  // words, instead of "No books yet".
  if (otherWarehouses) {
    const { warehouseName, matches: n } = otherWarehouses;
    return (
      <EmptyState
        icon={BookOpen}
        title={`Nothing here in ${warehouseName}`}
        description={`${n === 1 ? '1 item matches' : `${n} items match`} in your other warehouses. This view is filtered to ${warehouseName}.`}
        action={<ClearWarehouseFilterButton label="Search all warehouses" />}
      />
    );
  }
  // A filter or a search that leaves nothing is the table's own no-match
  // state, with the filter bar, the active chips and "Clear all filters",
  // in every mode (grouping walk 2026-10-20, W4 no-match; see the Items
  // page). It used to be "No books yet" with an offer to add a first book
  // whenever the view had no search, stock view or Auto-archived only chip,
  // and a stock view or the Expected chip had a page-level state without
  // the bar: their words ("No low-stock books", "No out-of-stock books", "No
  // expected books") are the table's now, unchanged (listEmptyMessage).
  if (listFilterActive(params)) return null;
  // The Archived view with nothing archived (no filter on it: see above).
  if (lifecycleStatus === 'archived') {
    return (
      <EmptyState
        icon={BookOpen}
        title="No archived books"
        description="Nothing here yet. Books you archive will show up in this view."
        cta={{ label: 'Back to active books', href: '/dashboard/books' }}
      />
    );
  }
  // The list itself is empty and nothing filters it.
  return (
    <EmptyState
      icon={BookOpen}
      title="No books yet"
      description={
        canCreate
          ? 'Add your first book — title, ISBN, author, quantity. Books roll up into the same dashboard totals as regular items.'
          : 'No books have been added to this organization yet.'
      }
      cta={canCreate ? { label: 'Add your first book', href: '/dashboard/books/new' } : undefined}
    />
  );
}
