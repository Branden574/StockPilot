import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useIsFocused, useNavigation, useRouter } from 'expo-router';
import {
  ArrowLeft,
  Barcode,
  BookMarked,
  Box,
  Check,
  ChevronRight,
  Layers,
  ListChecks,
  Menu,
  Package,
  Plus,
  Search,
  type LucideIcon,
} from 'lucide-react-native';
import * as React from 'react';
import {
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomTabBarHeight } from 'expo-router/js-tabs';

import {
  ActiveFilterPill,
  FILTER_GENERIC_CHARTER_ID,
  FilterButton,
  FilterSheet,
  EMPTY_FILTER_STATE,
  activeFilterCount,
  type FilterOption,
  type FilterState,
} from '@/components/filter-sheet';
import { CountSelectBar } from '@/components/count-select-bar';
import { ListViewToggle } from '@/components/list-view-toggle';
import { GroupGridCell, PhotoGridCell } from '@/components/photo-grid-cell';
import { Hair } from '@/components/ui/card';
import { CheckboxMark } from '@/components/ui/checkbox';
import { Paginator } from '@/components/ui/paginator';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { ItemListSkeleton } from '@/components/ui/skeleton';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { Thumb } from '@/components/ui/thumb';
import {
  gridCellWidth,
  gridColumnsFor,
  loadListView,
  saveListView,
  type ListViewMode,
} from '@/lib/list-view-mode';
import { onRecordsUngrouped } from '@/lib/ungroup-selected';
import { countSelection, useIsPicked } from '@/lib/use-count-selection';
import { showWriteCtaForRole } from '@/lib/cta-gating';
import { countSelectOffers } from '@/lib/count-select-offers';
import { startOrderOffered } from '@/lib/order-storefront/start-order-items';
import { useEnabledModules } from '@/lib/enabled-modules';
import {
  attachDisplayGroups,
  groupRowAccessibilityActions,
  groupSelectedHref,
  listIsNarrowed,
  onDisplayGroupsChanged,
  readDisplayGroups,
  runGroupRowAccessibilityAction,
} from '@/lib/display-groups';
import {
  TRAILING_COLUMN_MAX_WIDTH,
  fontScaleKey,
  gridCellKey,
  shouldStackRow,
} from '@/lib/dynamic-type-layout';
import { listStatusPredicate, stockPill, stockPillFor } from '@/lib/expected-items';
import { onlySiteLocations } from '@/lib/location-filter';
import { signListThumbnails } from '@/lib/image-cache';
import { readErrorMessage, settleIdBatchRead, type PageResult } from '@/lib/id-batches';
import { readAllLookupPages } from '@/lib/lookup-pages';
import { readPlaceHoldings, readPrimaryPhotos } from '@/lib/id-reads';
import {
  gridGroupPlaces,
  gridLocationLabel,
  gridPlaceText,
  type PlaceHolding,
} from '@/lib/grid-location';
import { resolveListThumbnails } from '@/lib/list-thumbnails';
import { itemListGlyph, type ItemListGlyph } from '@/lib/item-list-glyph';
import {
  buildGroupUnits,
  buildGroupedRows,
  ungroupFactsByItem,
  type GroupedRow as InventoryGroupedRow,
} from '@/lib/inventory-grouping';
import {
  GROUPS_PER_PAGE,
  POSTGREST_MAX_ROWS,
  paginateGroups,
  readIsComplete,
} from '@/lib/inventory-paging';
import {
  appendDroppingSeen,
  buildPagedFilters,
  readItemRowsByIds,
  readPagedFirstPage,
  readPagedPage,
  walkFromFirstPage,
} from '@/lib/inventory-paged-read';
import { usePagedList } from '@/lib/use-paged-list';
import { PagedFooter, PagedRestNote } from '@/components/paged-footer';
import { useDisplayGroupReveal } from '@/lib/use-display-group-reveal';
import { useKeepGridPlace } from '@/lib/use-keep-grid-place';
import { supabase } from '@/lib/supabase';
import { useEffectivePermissions } from '@/lib/use-effective-permissions';
import { useRole } from '@/lib/use-role';
import { useCreateControlOffer } from '@/lib/use-screen-access';
import {
  GROUP_COPY,
  countingUnitLabel,
  groupRollupLabel,
  type CountingUnit,
  type DisplayGroupRef,
} from '@stockpilot/core';
import { FONT, RADIUS } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';
import { useWarehouseScope, warehouseScopeMessage } from '@/lib/warehouse-scope';
import { NO_WORKSPACE_LINE, retryWorkspace, useWorkspace } from '@/lib/use-workspace';
import { useNotInWorkspace } from '@/lib/use-not-in-workspace';
import { NOT_IN_WORKSPACE_COPY } from '@/lib/proposed-copy';
import { MobileTour } from '@/components/onboarding/mobile-tour';
import { useTourActive, useTourTarget, useTourVisible } from '@/lib/tour-targets';
import {
  inventoryTourToShow,
  MOBILE_INVENTORY_TOUR,
  type MobileTourDefinition,
} from '@/lib/onboarding';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GlassSubline } from '@/components/ui/glass/parts';
import {
  glassCardStyle,
  glassFamilyTitle,
  glassGroupRow,
  glassPillLabel,
  glassQuantity,
  glassRowSub,
  glassRowTitle,
  glassSearchBox,
  glassSearchInput,
} from '@/components/ui/glass/primitive-styles';
import {
  GLASS_LOOKUP,
  GLASS_LOOKUP_NAV_TITLE,
  GLASS_LOOKUP_SEPARATOR_INSET,
  GLASS_LOOKUP_THUMB,
  glassCountLine,
} from '@/components/ui/glass/screens/lookup';
import { useGlass } from '@/components/ui/glass/use-glass';
import { inventoryViewPredicate } from '@stockpilot/core';

interface Item {
  id: string;
  name: string;
  sku: string;
  quantity_on_hand: number;
  reorder_point: number;
  status: string;
  /** Always 'product' on this tab (ITEMS_VIEW); read so the row glyph is
   *  decided by the item's own type, never by its category name alone. */
  item_type: string | null;
  category_id: string | null;
  category_name: string | null;
  primary_location_id: string | null;
  charter_id: string | null;
  /** The warehouse the record belongs to: the Grid card's site (N57). */
  warehouse_id: string | null;
  imageUrl: string | null;
  updated_at: string | null;
  /** True only when the SYSTEM auto-archived this item on zero stock
   *  (migration 0266) — drives the item detail "Auto-archived" badge.
   *  Meaningless unless status === 'archived'. */
  auto_archived: boolean;
  /** True while a PO-created item is awaiting its FIRST receipt
   *  (migration 0277; a DB trigger clears it when stock arrives). Flagged
   *  rows are hidden from the default list and only surface under the
   *  filter sheet's Expected option, where they wear an EXPECTED pill
   *  instead of the misleading OUT. */
  awaiting_first_receipt: boolean;
  /** Sports (0298). Stored product-group id — the primary grouping signal. */
  group_id: string | null;
  /** Sports (0298). Stored size, used to order a grouped run's members. */
  variant_size: string | null;
  /** The group's counting unit, read from the embedded product_groups row. */
  counting_unit: string | null;
  /** Group selected (0400): the record's explicit display group, read from
   *  item_display_group_members next to the list and attached (never a column
   *  of the item). Display only. */
  display_group_id?: string | null;
  display_group_name?: string | null;
  display_group_version?: number | null;
}

/**
 * The counting unit off a to-one `product_groups` embed. PostgREST types a
 * to-one embed as an array but returns a single object at runtime, and it is
 * simply absent for an ungrouped item — handle all three shapes rather than
 * indexing blind.
 */
function readCountingUnit(embed: unknown): string | null {
  const row = Array.isArray(embed) ? embed[0] : embed;
  const unit = (row as { default_counting_unit?: unknown } | null | undefined)
    ?.default_counting_unit;
  return typeof unit === 'string' ? unit : null;
}

/** One FlatList entry: a size-run header, a same-SKU collapse header (Model B),
 *  or a plain item row (a standalone item, an expanded size-run member, or an
 *  expanded SKU-group placement). Shared shape + composition live in
 *  lib/inventory-grouping.ts so this list matches the web table exactly. */
type GroupedRow = InventoryGroupedRow<Item>;

// Stable, module-scoped helpers so the FlatList doesn't see a new
// keyExtractor / header element on every render — both are common
// causes of full-list re-renders during scroll.
const keyExtractor = (r: GroupedRow): string => r.key;
const listHeader = <View style={{ height: 6 }} />;

/**
 * The list is a prefix of the matching items: say so, with both numbers from
 * the same population (see the note where it renders). One place for the words,
 * pinned above the list or, at the accessibility sizes, at its top (N79).
 */
function TruncatedNote({
  loadedRowCount,
  serverRowCount,
}: {
  loadedRowCount: number;
  serverRowCount: number | null;
}) {
  return (
    <Body muted size={11.5} style={{ marginTop: 8 }}>
      {`Showing the first ${loadedRowCount.toLocaleString()} of ${(serverRowCount ?? loadedRowCount).toLocaleString()} items. Search or filter to narrow — grouped totals below cover only the loaded rows.`}
    </Body>
  );
}
/** Space between the Grid's cards (F13). */
const GRID_GAP = 10;
const gridColumnWrapperStyle = { gap: GRID_GAP, marginBottom: GRID_GAP } as const;

/** A size run's count words ("3 sizes", "3 variants", or the stored group's roll-up). */
function sizeRunSubtitle(
  groupId: string | null,
  countingUnit: string | null,
  sizeCount: number,
  total: number,
): string {
  // A STORED group knows what it is and what it counts in: "3 variants · 18
  // pairs total". A name-derived run knows neither, so it keeps the weaker
  // "3 sizes" claim — every ungrouped org reads exactly as before.
  return groupId && countingUnit
    ? groupRollupLabel(sizeCount, total, countingUnitLabel(countingUnit as CountingUnit, total))
    : groupId
      ? `${sizeCount} variant${sizeCount === 1 ? '' : 's'}`
      : `${sizeCount} size${sizeCount === 1 ? '' : 's'}`;
}
/** A same-SKU or explicit group's count words, when the screen gave none. */
function placementSubtitle(countLabel: string | undefined, placementCount: number): string {
  return countLabel ?? `${placementCount} placement${placementCount === 1 ? '' : 's'}`;
}

/** Columns the list read selects — deliberately lean: exactly what a row
 *  renders (plus the fields a collapsed header rolls up), because this read now
 *  returns the whole filtered set rather than a 50-row window. */
// `group_id` / `variant_size` (mig 0298) ride along so the size-run collapse
// uses STORED identity where it exists instead of a regex over the name — the
// same rule web applies, out of the same shared `groupBySizeRun`. Both are
// NULL for every ungrouped item in every org (there is no backfill), so a
// non-sports org's list is unchanged. The embedded product_groups row supplies
// the counting unit for the header; a to-one embed costs no extra round trip
// and resolves to nothing when group_id is null. The embed carries no status
// filter ON PURPOSE — an item whose GROUP was archived is still an item on this
// list, and its size-run header still has to say "52 pairs" rather than fall
// back to a bare count (web's `displayByIds` takes the same stance).
const ITEM_COLUMNS = `id, name, sku, quantity_on_hand, reorder_point, status, category_id,
           item_type, primary_location_id, charter_id, warehouse_id, updated_at, auto_archived,
           awaiting_first_receipt, group_id, variant_size,
           category:categories!category_id (name),
           product_group:product_groups!group_id (default_counting_unit)`;

/** One definition of the Items tab, shared with the web list. */
const ITEMS_VIEW = inventoryViewPredicate('items');

/** One row of the list read (one request or one page by id) as the screen holds it. */
function toItemRow(row: unknown): Item {
  const r = row as Record<string, unknown>;
  const cat = r.category as { name?: string } | { name?: string }[] | null;
  const catName = Array.isArray(cat) ? (cat[0]?.name ?? null) : (cat?.name ?? null);
  return {
    id: r.id as string,
    name: r.name as string,
    sku: r.sku as string,
    quantity_on_hand: Number(r.quantity_on_hand) || 0,
    reorder_point: Number(r.reorder_point) || 0,
    status: r.status as string,
    item_type: (r.item_type as string | null) ?? null,
    category_id: (r.category_id as string | null) ?? null,
    category_name: catName,
    primary_location_id: (r.primary_location_id as string | null) ?? null,
    charter_id: (r.charter_id as string | null) ?? null,
    warehouse_id: (r.warehouse_id as string | null) ?? null,
    updated_at: (r.updated_at as string | null) ?? null,
    auto_archived: Boolean(r.auto_archived),
    awaiting_first_receipt: Boolean(r.awaiting_first_receipt),
    group_id: (r.group_id as string | null) ?? null,
    variant_size: (r.variant_size as string | null) ?? null,
    counting_unit: readCountingUnit(r.product_group),
    imageUrl: null,
  } as Item;
}


export default function Inventory() {
  const router = useRouter();
  const navigation = useNavigation();
  const { c } = useTheme();
  // Liquid Glass (iOS-Lookup.dc.html): the board's title, search field, count
  // line and grouped rows over the scene; every control and line Classic has
  // keeps its place, so typed searches, filters and the list stay mounted.
  const lg = useGlass();
  // The bottom tab bar uses position: 'absolute' (see (tabs)/_layout.tsx),
  // so the FlatList content extends behind it. Use the navigator's
  // real height — covers the home-indicator inset on every iPhone form
  // factor — and add breathing room so the last row never feels glued
  // to the blur edge.
  const tabBarHeight = useBottomTabBarHeight();
  // Dynamic Type: read ONCE here and pass down, rather than subscribing every
  // memoised row to window dimensions — this list is a do-not-regress perf
  // surface (50 rows a page). A boolean prop is memo-stable, so nothing
  // re-renders until the user actually changes Larger Text.
  const { fontScale } = useWindowDimensions();
  const stackRows = shouldStackRow(fontScale);
  // N79: at the accessibility sizes the eyebrow, the title and the "Showing
  // the first 1,000" note scroll with the list as its header, as New count's
  // introduction does (B116). Pinned above the list, they took the whole
  // screen at the largest size and the list got no room. The search field,
  // Table/Grid and the Tour stay pinned (a remount would reset an open tour).
  const headScrolls = stackRows;
  // A live text-size change left the title, the search area's lines, the rows
  // and the pager at their old measured size with the text drawn at the new
  // one, so they clipped until the screen was opened again (the same stale
  // measurement as docket B10, React Native's). What is laid out at one size
  // carries this key, so a new size remounts and measures it afresh. The list
  // keeps its place; the search words, filters, selection and page are this
  // screen's state. The tour is left mounted (a remount resets it), and so is
  // the select bar: its role, permission and module hooks start a workspace
  // load (organization_members, user_profiles, warehouses) on every mount. A
  // string that changes only with the size, so the memoised rows stay
  // memo-stable.
  const scaleKey = fontScaleKey(fontScale);
  const openDrawer = () => (navigation as { openDrawer?: () => void }).openDrawer?.();
  const {
    activeOrgId,
    activeWarehouseId,
    loading: workspaceLoading,
    warehouses,
  } = useWorkspace();
  const accountInNoWorkspace = useNotInWorkspace();
  // Derived, not stored: orgId IS the workspace switcher's active org. It used
  // to be useState mirrored from activeOrgId by an effect, which is the same
  // value one render late.
  const orgId = activeOrgId;
  // The WHOLE filtered set, not a page of it (one request, capped at
  // POSTGREST_MAX_ROWS). Pagination happens below, over GROUPS, so a SKU's
  // placements can never land on two pages.
  const [items, setItems] = React.useState<Item[]>([]);
  const searchTargetRef = useTourTarget('inventory-search');
  const addTargetRef = useTourTarget('inventory-add');
  const tourActive = useTourActive('mobile-inventory');
  const [q, setQ] = React.useState('');
  const [page, setPage] = React.useState(1);
  // Size-run grouping (apparel): collapse a run of same-base sized items on this
  // page into one expandable header, keyed by the derived style base. Collapsed
  // by default. (Grouping is per loaded page here — the web run-aware pagination
  // is a heavier client-load refactor; PAGE_SIZE 50 keeps splits rare.)
  const [expandedGroups, setExpandedGroups] = React.useState<Set<string>>(new Set());
  // Model B: a single SKU can be MULTIPLE inventory_items rows (one per
  // charter/bin/warehouse placement — migration 0234). Collapse those into one
  // header row on this page, matching the web Items table. Tracks the expanded
  // SKUs; separate from the size-run set above so their keys never collide.
  const [expandedSkuGroups, setExpandedSkuGroups] = React.useState<Set<string>>(new Set());
  // Group selected (0400): the organization's explicit display groups by
  // record id, read under the member's RLS with every load (in parallel with
  // the rows) and again after a Save elsewhere; and the groups expanded here.
  const [displayGroups, setDisplayGroups] = React.useState<ReadonlyMap<string, DisplayGroupRef>>(
    new Map(),
  );
  const [expandedExplicitGroups, setExpandedExplicitGroups] = React.useState<Set<string>>(
    new Set(),
  );
  // "Add to group" is offered to someone who can edit items. Cosmetic only:
  // the review screen and POST /api/v1/items/grouping decide.
  const { role } = useRole();
  const permissions = useEffectivePermissions();
  const canEditItems = showWriteCtaForRole(role, permissions, 'items:update');
  // New item is offered only to someone who can create items (items:create,
  // which the server asserts on every create), by the one rule for create
  // controls (screen-access.ts createControlOffer). A viewer was offered the
  // form and refused on Save.
  const createOffer = useCreateControlOffer('items:create');
  const canCreateItems = createOffer === 'offered';
  // The tour, with or without its + step: none until that answer is settled,
  // and the one it started with while it is open (onboarding.ts
  // inventoryTourToShow). Held in state, updated while rendering.
  const tourOpen = useTourVisible(MOBILE_INVENTORY_TOUR.id);
  const [inventoryTour, setInventoryTour] = React.useState<MobileTourDefinition | null>(null);
  const nextInventoryTour = inventoryTourToShow(inventoryTour, createOffer, tourOpen);
  if (nextInventoryTour !== inventoryTour) setInventoryTour(nextInventoryTour);
  // Select is offered only when the select bar has something to offer (B42):
  // Review to someone who can start a count, Group and Ungroup to someone who
  // can edit items. A viewer was offered Select and a bar whose Review the
  // server always refused.
  const enabledModules = useEnabledModules();
  const selectOffers = countSelectOffers({ role, permissions, enabledModules });
  // Start an order (F6-7) is a select-bar action too: Select is offered to a
  // member who may place orders even when nothing else is on the bar.
  const startOrderAvailable = startOrderOffered({ role, permissions, enabledModules });
  const selectAny = selectOffers.any || startOrderAvailable;
  // True ONLY when the read hit PostgREST's cap, i.e. the rows in hand are a
  // prefix of the filtered set. At current volumes (257 items on the largest
  // org, cap 1000) this never fires; when it does it is disclosed above the
  // list AND on every collapsed header, never silently.
  const [truncated, setTruncated] = React.useState(false);
  // F11-7: past the cap the list is read in pages (lib/inventory-paged-read.ts). `paged.walk` is the walk of
  // such a list (null for every list of 1,000 rows or fewer, which reads as it always did). `pagedFirstFailed`:
  // the pages past the first 1,000 did not load, so the list in hand is the first 1,000 and says so.
  // `pagedSearchCut`: an Items search with more than 8 words, of which the paged read uses the first 8.
  const [pagedFirstFailed, setPagedFirstFailed] = React.useState(false);
  const [pagedSearchCut, setPagedSearchCut] = React.useState(false);
  /** A refused list read, disclosed above the list. Never a silent empty state
   *  — an error is not the same claim as "this org has no items". */
  const [loadError, setLoadError] = React.useState<string | null>(null);
  // No workspace could be loaded (a first sign-in offline): the read never
  // starts, so the list says so, with a pull that loads the workspace again,
  // never a skeleton that does not end. Every place that asks whether the
  // read failed asks listFailed, so no count is quoted and the empty list is
  // a list that did not load.
  const noWorkspace = !orgId && !workspaceLoading;
  // In no workspace at all (not a read that failed): the list says so in
  // place of "did not load", and the line over it is not shown.
  const notInWorkspace = noWorkspace && accountInNoWorkspace;
  const listFailed = noWorkspace || loadError !== null;
  // Load token: only the newest load may write state. The load is debounced
  // and pull-to-refresh can overlap it, so an older load finishing late could
  // otherwise put back its rows, or its error, over a newer answer.
  const loadSeq = React.useRef(0);
  // Signed thumbnail URLs, resolved for the CURRENT PAGE's rows only and kept
  // across page flips. Keyed by item id; a null value means "resolved, has no
  // image", so a photoless item is never re-queried.
  //
  // CACHED PER LOAD, NOT PER SESSION. It is dropped by `load()` — pull-to-
  // refresh and every query/filter/warehouse change — because it caches a read
  // of item_images, and "resolved, no image" is exactly the entry a freshly
  // uploaded cover has to be able to overwrite. Held for the life of the screen
  // it froze the first answer, so a cover added in the app never appeared again
  // that session, a regression against the old per-load fetch. Page flips do
  // NOT clear it: that is the cross-page saving it exists for.
  const [images, setImages] = React.useState<ReadonlyMap<string, string | null>>(new Map());
  // N57: where each record's stock sits (item_stock_levels at every location
  // kind), resolved for the CURRENT PAGE's rows in one batched read, kept
  // across page flips and dropped by `load()`, exactly as `images` is. An
  // empty list records "resolved, no stock anywhere". The Grid card names the
  // rack and the site from it; a record not resolved yet shows no line.
  const [places, setPlaces] = React.useState<ReadonlyMap<string, PlaceHolding[]>>(new Map());
  const listRef = React.useRef<FlatList<GroupedRow> | null>(null);
  const [filter, setFilter] = React.useState<FilterState>(EMPTY_FILTER_STATE);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  // Exact server count over the same predicates. Equal to items.length except
  // in the truncated case, where it is what the disclosure quotes.
  const [serverRowCount, setServerRowCount] = React.useState<number | null>(null);
  // Rows the SERVER returned, BEFORE the client-side 'low' pass. The truncation
  // disclosure has to compare like with like: `items.length` is post-'low'
  // while `serverRowCount` counts the pre-'low' predicate set, so quoting one
  // against the other printed a ratio between two different populations.
  const [loadedRowCount, setLoadedRowCount] = React.useState(0);
  // Cycle-count select mode: tapping a row toggles it into the shared
  // count-selection store instead of opening the item.
  const [selectMode, setSelectMode] = React.useState(false);
  // Table / Grid (F13): the same page of rows drawn as photo cards. Kept on
  // this device for this tab; a new device shows the list. Read once on mount,
  // so the list draws first and the grid replaces it only if it was chosen.
  const [listView, setListView] = React.useState<ListViewMode>('list');
  React.useEffect(() => {
    let live = true;
    void loadListView(AsyncStorage, 'items').then((m) => {
      if (live) setListView(m);
    });
    return () => {
      live = false;
    };
  }, []);
  const onListViewChange = React.useCallback((next: ListViewMode) => {
    setListView(next);
    void saveListView(AsyncStorage, 'items', next);
  }, []);
  // The window's size picks the Grid's column count (F13).
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const gridMode = listView === 'grid';
  const gridColumns = gridColumnsFor(windowWidth, windowHeight, fontScale);
  const gridCellW = gridCellWidth({
    windowWidth,
    columns: gridColumns,
    sidePadding: lg ? 16 : 20,
    gap: GRID_GAP,
  });
  // N58: a live text-size change mounts fresh Grid cards (keyed on the size
  // through the keyExtractor), as the Table's rows are; they kept the old
  // measured size and drew every line clipped. The list keeps its place.
  const gridKeyExtractor = React.useCallback(
    (r: GroupedRow): string => gridCellKey(r.key, scaleKey),
    [scaleKey],
  );
  // Select mode ends when the bar stops having anything to offer (the role or
  // the permissions arrived, or changed), so no bar is left with no action.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- leaves select mode when the offers change; a no-op when it is already off
    if (!selectAny) setSelectMode(false);
  }, [selectAny]);
  // The select bar's measured height (it grows when its actions wrap at large
  // text sizes). While it shows, the list's end clears it too, so the last
  // rows and the pager are never left under the bar.
  const [selectBarHeight, setSelectBarHeight] = React.useState(0);
  // Warehouse-scoped users (staff/viewer): the loaded snapshot's scope drives
  // the same banner the web Items list shows, so a narrowed list reads as
  // intentional. undefined (not synced yet) renders nothing.
  const warehouseScope = useWarehouseScope();
  const scopeMessage = warehouseScopeMessage(warehouseScope);

  // Lookup tables for the filter sheet + the active-filter pill summary
  const [categories, setCategories] = React.useState<FilterOption[]>([]);
  const [locations, setLocations] = React.useState<FilterOption[]>([]);
  const [charters, setCharters] = React.useState<FilterOption[]>([]);

  const categoryMap = React.useMemo(
    () => new Map(categories.map((x) => [x.id, x.name] as const)),
    [categories],
  );
  const locationMap = React.useMemo(
    () => new Map(locations.map((x) => [x.id, x.name] as const)),
    [locations],
  );
  const charterMap = React.useMemo(
    () => new Map(charters.map((x) => [x.id, x.name] as const)),
    [charters],
  );
  const warehouseMap = React.useMemo(
    () => new Map(warehouses.map((w) => [w.id, w.name] as const)),
    [warehouses],
  );

  const loadLookups = React.useCallback(async (orgIdParam: string) => {
    const [cats, locs, chts] = await Promise.all([
      readAllLookupPages<{ id: string; name: string }>(
        (from, to) =>
          supabase
            .from('categories')
            .select('id, name')
            .eq('organization_id', orgIdParam)
            .is('deleted_at', null)
            .order('name', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to) as PromiseLike<PageResult<{ id: string; name: string }>>,
      ),
      // Sites only, as the web's filter offers them (core isSiteLocation, see
      // lib/location-filter.ts): never a rack, shelf, crate, bin or area, never
      // the Staging or Unplaced bucket.
      onlySiteLocations(
        supabase
          .from('locations')
          .select('id, name')
          .eq('organization_id', orgIdParam)
          .is('deleted_at', null),
      ).order('name', { ascending: true }),
      readAllLookupPages<{ id: string; name: string; code: string | null }>(
        (from, to) =>
          supabase
            .from('charters')
            .select('id, name, code')
            .eq('organization_id', orgIdParam)
            .order('name', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to) as PromiseLike<
            PageResult<{ id: string; name: string; code: string | null }>
          >,
      ),
    ]);
    setCategories(((cats.data ?? []) as { id: string; name: string }[]) ?? []);
    setLocations(((locs.data ?? []) as { id: string; name: string }[]) ?? []);
    setCharters(
      ((chts.data ?? []) as { id: string; name: string; code: string | null }[]).map((c) => ({
        id: c.id,
        name: c.code ? `${c.name} · ${c.code}` : c.name,
      })),
    );
  }, []);

  // The pages after the first one of a long list (F11-7). A page's rows go under the rows shown; "Start again
  // from the top" reads the list again from its first page.
  const paged = usePagedList<Item>({
    onRows: (more) => {
      setItems((prev) => appendDroppingSeen(prev, more));
      setLoadedRowCount((n) => n + more.length);
    },
    onRestart: () => {
      if (orgId) void load(orgId, q, filter, activeWarehouseId);
    },
  });
  const { clear: pagedClear, begin: pagedBegin } = paged;

  const load = React.useCallback(
    async (orgIdParam: string, query: string, f: FilterState, warehouseScopeId: string | null) => {
      const seq = (loadSeq.current += 1);
      const sortMap: Record<typeof f.sort, { col: string; asc: boolean }> = {
        updated_desc: { col: 'updated_at', asc: false },
        name_asc: { col: 'name', asc: true },
        name_desc: { col: 'name', asc: false },
        qty_desc: { col: 'quantity_on_hand', asc: false },
        qty_asc: { col: 'quantity_on_hand', asc: true },
      };
      const ord = sortMap[f.sort];

      // 'low' has to be filtered client-side (reorder_point is a per-row
      // column we can't express in a PostgREST .filter). It now runs over the
      // COMPLETE set rather than a widened window, so it is an ordinary filter
      // like any other, not a source of missing siblings.
      const isLow = f.status === 'low';

      // The STOCK section's radio swaps which bucket this screen shows —
      // active items by default, Archived for the archive, and Expected
      // (mig 0277) for PO-created phantoms awaiting their first receipt.
      // Never combined with 'low'/'out': an archived item is definitionally
      // out of stock already, and a phantom has no stock to be low/out OF.
      // listStatusPredicate (pure, tested) owns the mapping; every default
      // view carries awaiting_first_receipt=false so phantoms never read
      // as "Out of stock" before anything was delivered.
      const pred = listStatusPredicate(f.status);

      // EVERY predicate lives in ONE place. It used to serve two reads (the
      // visible page and a per-SKU count) that had to see the identical
      // dataset; there is only one read now, but the builder stays — it is
      // what guarantees the row read and its exact count can never drift, and
      // it is the seam any future second read must go through. Generic over
      // the column list so PostgREST still infers row types from each literal
      // select. (Mirrors books.tsx.)
      const scoped = <Q extends string>(columns: Q, opts?: { count: 'exact' }) => {
        let r = supabase
          .from('inventory_items')
          .select(columns, opts)
          .eq('organization_id', orgIdParam)
          .eq('awaiting_first_receipt', pred.awaitingFirstReceipt)
          // WHAT BELONGS ON THIS TAB comes from @stockpilot/core, the same
          // definition the web list uses. This used to be `.neq('item_type',
          // 'book')` with no rental filter, which listed rentals web did not:
          // measured on production, two rental items were on this tab and
          // absent from web's. A new item_type would have drifted the same way.
          .eq('item_type', ITEMS_VIEW.itemType)
          .eq('is_rental', ITEMS_VIEW.isRental)
          .is('deleted_at', null);
        if (pred.lifecycle) {
          r = r.eq('status', pred.lifecycle);
        }
        // Active warehouse scoping — when the drawer's workspace switcher
        // narrows to a single warehouse, the list scopes to it. Mirrors
        // the web sidebar's per-warehouse filter.
        if (warehouseScopeId) {
          r = r.eq('warehouse_id', warehouseScopeId);
        }
        if (query.trim()) {
          // Match items containing EVERY word of the query (across name / sku /
          // barcode), so a multi-word search like "purple shirt" matches
          // "ACE Purple T-Shirt" — instead of a literal substring search for the
          // whole phrase, which matched nothing. Each .or() group is AND-ed with
          // the others by PostgREST. Double-quote each value so reserved chars
          // (, ( ) . — common in titles / model numbers / ISBNs) stay literal.
          const words = query.trim().split(/\s+/).filter(Boolean);
          for (const word of words) {
            const term = word.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            r = r.or(`name.ilike."%${term}%",sku.ilike."%${term}%",barcode.ilike."%${term}%"`);
          }
        }
        if (f.categoryIds.length > 0) {
          // in-list-bound: user-picked category filter chips
          r = r.in('category_id', f.categoryIds);
        }
        if (f.locationIds.length > 0) {
          // The record's LOCATION, as the web and the Books tab filter (B28,
          // 2026-10-25; see lib/location-filter.ts). An item's primary location
          // is a site label, and stock no longer sits AT a site: since the
          // no-rack rule (#253) stock nobody placed waits in Unplaced, and a
          // rack is its own location with no parent site. Matching stock HELD
          // at the chosen site found only stock left there by mistake.
          // in-list-bound: user-picked location filter chips, a handful of sites
          r = r.in('primary_location_id', f.locationIds);
        }
        if (f.charterIds.length > 0) {
          const wantsGeneric = f.charterIds.includes(FILTER_GENERIC_CHARTER_ID);
          const real = f.charterIds.filter((x) => x !== FILTER_GENERIC_CHARTER_ID);
          if (wantsGeneric && real.length > 0) {
            // PostgREST .or() — match items with no charter OR in selected charters
            // in-list-bound: user-picked charter filter chips
            r = r.or(`charter_id.is.null,charter_id.in.(${real.join(',')})`);
          } else if (wantsGeneric) {
            r = r.is('charter_id', null);
          } else {
            // in-list-bound: user-picked charter filter chips
            r = r.in('charter_id', real);
          }
        }
        // Stock status: 'out' is qty<=0; 'low' is qty<=reorder and reorder>0.
        // Reorder is per-row, so 'low' has to be a client-side pass below.
        if (f.status === 'out') r = r.lte('quantity_on_hand', 0);
        return r;
      };

      // ── ONE request for the WHOLE filtered set ───────────────────────────
      // Not a 50-row window. Server paging was the ONLY reason a SKU's
      // placements could land on two pages, and the datasets it was paging are
      // tiny: 257 active items on the largest production org, against
      // PostgREST's 1000-row cap. Holding the set lets the GROUP be the unit
      // of pagination (below), which is the requirement — a family whole on
      // exactly one page — and costs one round trip instead of one per page.
      //
      // `id` is a SECONDARY sort key: updated_at / name / quantity all tie
      // freely, and ties ordered differently between two fetches can put a row
      // in two groups or none.
      const listRead = <Q extends string>(columns: Q) =>
        scoped(columns, { count: 'exact' })
          .order(ord.col, { ascending: ord.asc })
          .order('id', { ascending: true })
          .limit(POSTGREST_MAX_ROWS);
      // Group selected (0400): the memberships, read beside the rows (never a
      // column of them). It never fails the list: a failed read groups
      // nothing, and the rows render as they always did.
      const groupsRead = readDisplayGroups(supabase as never, orgIdParam);
      const { data, count, error, status: listStatus } = await listRead(ITEM_COLUMNS);
      if (seq !== loadSeq.current) return;
      const nextDisplayGroups = await groupsRead;
      if (seq !== loadSeq.current) return;
      // FAIL LOUD (release-order rule). A console.warn is invisible on a phone,
      // so a refused read rendered "No items match." — a claim about the org's
      // inventory, made from an error. This read was WIDENED by the sports
      // branch with 0298's `group_id` / `variant_size` and a `product_groups`
      // embed, so against a database that has not taken 0294+ yet PostgREST
      // refuses the whole select and every item disappears. Say so instead.
      // readErrorMessage: never empty (an empty gateway error body would
      // otherwise hide the banner and leave "No items match.").
      if (error) {
        console.warn('inventory list', error);
        setLoadError(readErrorMessage(error, listStatus));
      } else {
        setLoadError(null);
      }
      let rows = (data ?? []).map(toItemRow);

      const returned = rows.length;

      // PAST THE CAP (F11-7). A set the one request could not hold whole (the exact count is above what came
      // back) is read in pages by inventory_list_page as the member, 50 units a page with every group whole,
      // and the page of rows is read by id. A list at or under the cap never gets here. The function applies the
      // phone's own rules (Low, search) itself, so the client 'low' pass below is for the plain read only. When
      // the function is not in the database, or the page does not load, the first rows in hand stay as they were
      // with the note above them (and, if it failed, a line saying the rest did not load).
      let restFailed = false;
      if (!readIsComplete({ returned, serverCount: count ?? null, limit: POSTGREST_MAX_ROWS }) && !error) {
        const { filters: pagedFilters, searchCut } = buildPagedFilters({
          view: 'items',
          lifecycle: pred.lifecycle,
          awaitingFirstReceipt: pred.awaitingFirstReceipt,
          warehouseId: warehouseScopeId,
          query,
          categoryIds: f.categoryIds,
          locationIds: f.locationIds,
          charterIds: f.charterIds,
          genericCharterId: FILTER_GENERIC_CHARTER_ID,
          out: f.status === 'out',
          low: isLow,
        });
        const readRows = async (ids: readonly string[]) =>
          (await readItemRowsByIds<Record<string, unknown> & { id: string }>(
            supabase as never,
            orgIdParam,
            ITEM_COLUMNS,
            ids,
          )).map(toItemRow);
        const pageArgs = {
          client: supabase as never,
          organizationId: orgIdParam,
          view: 'items' as const,
          sort: f.sort,
          filters: pagedFilters,
          readRows,
        };
        const first = await readPagedFirstPage<Item>(pageArgs);
        if (seq !== loadSeq.current) return;
        if (first.kind === 'page') {
          pagedBegin(walkFromFirstPage(first.page.answer), (cursor) =>
            readPagedPage<Item>({ ...pageArgs, cursor }),
          );
          setPagedFirstFailed(false);
          // a new walk opens at the top: the list is one long scroll, and the old offset would land near its end
          listRef.current?.scrollToOffset({ offset: 0, animated: false });
          setPagedSearchCut(searchCut);
          setTruncated(false);
          setItems(first.page.rows);
          setDisplayGroups(nextDisplayGroups);
          setServerRowCount(first.page.answer.total);
          setLoadedRowCount(first.page.rows.length);
          setImages(new Map());
          setPlaces(new Map());
          setLoading(false);
          return;
        }
        if (first.kind === 'failed') {
          restFailed = true;
          console.warn('inventory list, paged read', first.message);
        }
      }
      // This answer is the whole list (or its first 1,000 rows): it ends the walk of the list before it, so a page
      // that arrives later for that walk is dropped. (The walk of a new sort, filter, search or workspace, a pull
      // to refresh and Start again from the top ends here, when its answer replaces the rows, not while it waits.)
      pagedClear();
      setPagedFirstFailed(restFailed);
      setPagedSearchCut(false);
      if (isLow) {
        rows = rows.filter(
          (r) =>
            r.reorder_point > 0 && r.quantity_on_hand <= r.reorder_point && r.quantity_on_hand > 0,
        );
      }

      // The ONE way the rows in hand can still be short: an org whose filtered
      // set exceeds the server's cap. Detected from the RESPONSE against the
      // exact count over the same predicates — never from a local constant,
      // which is how a previous round shipped a guard comparing against 2000
      // while the real cap was 1000, so it could never fire.
      setTruncated(
        !readIsComplete({ returned, serverCount: count ?? null, limit: POSTGREST_MAX_ROWS }),
      );
      setItems(rows);
      setDisplayGroups(nextDisplayGroups);
      setServerRowCount(count ?? null);
      setLoadedRowCount(returned);
      // A load is the one moment the underlying data may have changed, so the
      // thumbnail cache is invalidated HERE and only here — pull-to-refresh and
      // every query/filter/warehouse change run through this function, while a
      // page flip does not. Without this a cover uploaded in the app never
      // reappeared, because a "resolved, no image" entry was never re-asked.
      setImages(new Map());
      setPlaces(new Map());
      setLoading(false);
    },
    [pagedClear, pagedBegin],
  );

  // The org comes from the workspace switcher (see the derived `orgId`
  // above). It used to be a standalone organization_members.limit(1) query
  // that ignored the active org — so a multi-org user who switched orgs kept
  // seeing the FIRST org's items while activeWarehouseId came from the
  // *switched* org, producing a permanently empty list (org A ∧
  // warehouse-of-org-B matches nothing).
  React.useEffect(() => {
    if (!activeOrgId) return;
    // Only load lookups here. The debounced effect below owns ALL list
    // fetching (it depends on orgId/q/filter/warehouse/page). Calling load()
    // here too fired a SECOND identical full list+image fetch on every
    // mount / org switch, racing the debounced one — pure wasted work. Matches
    // books.tsx, which has only the debounced fetch. The 250ms first-paint
    // delay is masked by the loading skeleton.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount: every set is post-await; the effect synchronizes with the server
    void loadLookups(activeOrgId);
  }, [activeOrgId, loadLookups]);

  // Whenever the query / filter / workspace changes, jump back to page 1.
  // Expansions are per-result-set display state, so drop them too — an
  // expansion carried over from another result set reads as a glitch. books.tsx
  // has always done this; Items did not, which was a visible difference on the
  // two screens the owner compares side by side. Both sets are cleared, exactly
  // as onPageChange below already clears both.
  React.useEffect(() => {
    setPage(1); // eslint-disable-line react-hooks/set-state-in-effect -- result-set reset: page/expansion are per-result-set display state and must drop when q/filter/workspace change; one-shot synchronous resets, no cascade (trailing form: inventory-list-wiring.test.ts pins `{ setPage(1);` verbatim)
    setExpandedGroups(new Set());
    setExpandedSkuGroups(new Set());
    setExpandedExplicitGroups(new Set());
  }, [q, filter, activeWarehouseId]);

  // NOT keyed on `page` any more: a page flip is a client-side slice of the
  // set already in memory, so it costs no request and no skeleton.
  React.useEffect(() => {
    if (!orgId) return;
    const t = setTimeout(() => load(orgId, q, filter, activeWarehouseId), 250);
    return () => clearTimeout(t);
  }, [q, filter, orgId, load, activeWarehouseId]);

  // An Ungroup saved on the review screen (owner 2026-10-12) can change a
  // record's SKU or size family as well as its group: re-read the rows (and
  // their memberships with them), not the memberships alone.
  React.useEffect(() => {
    if (!orgId) return;
    return onRecordsUngrouped(() => void load(orgId, q, filter, activeWarehouseId));
  }, [q, filter, orgId, load, activeWarehouseId]);

  async function onRefresh() {
    if (noWorkspace) {
      setRefreshing(true);
      try {
        await retryWorkspace();
      } finally {
        setRefreshing(false);
      }
      return;
    }
    if (!orgId) return;
    setRefreshing(true);
    await load(orgId, q, filter, activeWarehouseId);
    setRefreshing(false);
  }

  const onPageChange = React.useCallback((p: number) => {
    setPage(p);
    // Expansions are per-page display state; carrying one to another page
    // reads as a glitch. Matches books.tsx.
    setExpandedGroups(new Set());
    setExpandedSkuGroups(new Set());
    setExpandedExplicitGroups(new Set());
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  // Dismiss any keyboard left open from a previous screen / tab switch.
  // Tabs preserve mount state, so a focused search bar carries over.
  useFocusEffect(
    React.useCallback(() => {
      Keyboard.dismiss();
    }, []),
  );

  const filterCount = activeFilterCount(filter);

  const onItemPress = React.useCallback(
    (id: string) => {
      Keyboard.dismiss();
      router.push({ pathname: '/item/[id]', params: { id } });
    },
    [router],
  );

  const toggleGroup = React.useCallback((styleKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(styleKey)) next.delete(styleKey);
      else next.add(styleKey);
      return next;
    });
  }, []);

  const toggleSkuGroup = React.useCallback((sku: string) => {
    setExpandedSkuGroups((prev) => {
      const next = new Set(prev);
      if (next.has(sku)) next.delete(sku);
      else next.add(sku);
      return next;
    });
  }, []);

  const toggleExplicitGroup = React.useCallback((groupId: string) => {
    setExpandedExplicitGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  // "Add to group" on a record that shares a SKU with a group here: the review
  // opens on that group for this one record. Nothing joins a group by itself.
  const onAddToGroup = React.useCallback(
    (itemId: string, groupId: string) => {
      router.push(groupSelectedHref({ itemIds: [itemId], view: 'items', groupId }));
    },
    [router],
  );

  // N57: the site a Grid card names beside the rack — the record's warehouse,
  // else its primary location (a Site). Racks have no parent site, so the
  // warehouse is the building a worker walks into.
  const siteFor = React.useCallback(
    (it: Item): string | null =>
      (it.warehouse_id ? warehouseMap.get(it.warehouse_id) : null) ??
      (it.primary_location_id ? locationMap.get(it.primary_location_id) : null) ??
      null,
    [warehouseMap, locationMap],
  );

  // Secondary line for an expanded SKU-group placement — where its stock sits
  // (the rack, from the holdings: N57) and a charter or location label, so
  // same-SKU placements read distinctly (the SKU itself is shared and would be
  // redundant). Null falls back to the SKU.
  const placementSiteFor = React.useCallback(
    (it: Item): string | null =>
      (it.charter_id ? charterMap.get(it.charter_id) : null) ??
      (it.primary_location_id ? locationMap.get(it.primary_location_id) : null) ??
      null,
    [charterMap, locationMap],
  );
  // Where a record's stock sits ("Rack A3", "Unplaced"), once the page's
  // holdings are read; null until then.
  const placeFor = React.useCallback(
    (it: Item): string | null => (places.has(it.id) ? gridPlaceText(places.get(it.id)) : null),
    [places],
  );
  const placementLabelFor = React.useCallback(
    (it: Item): string | null =>
      gridLocationLabel({ place: placeFor(it), site: placementSiteFor(it) }),
    [placeFor, placementSiteFor],
  );
  // N57: a grouped card lists the racks its records sit on.
  const groupPlacesFor = React.useCallback(
    (rows: readonly Item[]): string | null => gridGroupPlaces(rows.map((r) => places.get(r.id))),
    [places],
  );

  // ── GROUP FIRST, THEN PAGE ────────────────────────────────────────────────
  // The whole filtered set is grouped into display UNITS (one collapsed SKU
  // family, one size run, or one standalone item = one card), and the PAGE is
  // a slice of units. That is the requirement: three placements of one SKU are
  // one header on ONE page, all three behind the chevron, whatever the sort or
  // page size. Identical to books.tsx except that size runs stay ON here.
  // Each record wears its display group (0400) before grouping, so core's one
  // rule (explicit group, then same SKU, then size run) decides the units.
  const groupedItems = React.useMemo(
    () => attachDisplayGroups(items, displayGroups),
    [items, displayGroups],
  );
  const units = React.useMemo(() => buildGroupUnits(groupedItems), [groupedItems]);
  // Ungroup anything (owner 2026-10-12): what each record would leave on
  // Ungroup (its group, a shared SKU, its size family, and the one it is
  // shown under in these units), kept with the pick when it is ticked.
  const ungroupFacts = React.useMemo(() => ungroupFactsByItem(groupedItems), [groupedItems]);
  const onToggleSelect = React.useCallback(
    (it: Item) => {
      countSelection.toggle({
        id: it.id,
        sku: it.sku,
        name: it.name,
        itemType: 'product',
        grouping: ungroupFacts.get(it.id),
      });
    },
    [ungroupFacts],
  );
  // A list past the cap is one scrolling list of the rows loaded so far (Load more under it, no page numbers),
  // so every loaded unit sits on one page; a list read whole keeps its pages of 50 groups.
  const pagedActive = paged.walk !== null;
  const pageView = React.useMemo(
    () =>
      pagedActive
        ? paginateGroups(units, { page: 1, groupsPerPage: Math.max(units.length, 1) })
        : paginateGroups(units, { page, groupsPerPage: GROUPS_PER_PAGE }),
    [units, page, pagedActive],
  );
  // The rows are a prefix of the matching items (the read hit the cap and the pages did not load), or a list too
  // long for whole groups (plain mode, above the function's ceiling) whose later rows are not loaded yet: a group
  // header may gain members, so it says so. A walk that has loaded everything draws whole groups.
  const groupsCutShort = truncated || (paged.walk?.mode === 'plain' && paged.walk.next !== null);
  // Rows in the filtered set. Exact from the rows themselves in the normal
  // case (we hold all of them); the server's count only when they are a prefix.
  //
  // The server count is over the PRE-'low' predicate set, so under the LOW view
  // adopting it put a different total in the eyebrow from the one the paginator
  // prints for the same screen. There the rows in hand are the only figure that
  // describes the population actually rendered.
  const datasetRowCount = paged.walk
    ? paged.walk.total
    : truncated && filter.status !== 'low'
      ? (serverRowCount ?? items.length)
      : items.length;

  // Thumbnails are resolved for the PAGE's rows only. The set read can return
  // up to 1000 rows and signing a transformed URL costs one request per path
  // (image-cache.ts falls back to per-path signing whenever a transform is
  // asked for), so signing the whole set would trade a saved page fetch for
  // hundreds of storage calls. Resolved URLs are kept across page flips, and
  // the signed-URL cache means a revisit is free.
  const pageItems = pageView.pageItems;
  const unresolvedIds = React.useMemo(
    () => pageItems.filter((it) => !images.has(it.id)).map((it) => it.id),
    [pageItems, images],
  );
  React.useEffect(() => {
    if (!orgId || unresolvedIds.length === 0) return;
    let cancelled = false;
    void (async () => {
      // Batched: with size runs on, one page can hold several hundred ids,
      // which broke the old single `.in()` read on URL length. A failed read
      // or signing round records NOTHING: the rows show their glyph for now
      // and the next page view or pull-to-refresh asks again. It used to
      // ignore the read's error and record every id as "no photo".
      //
      // Never the full-resolution original: web/PO-imported product and
      // book-cover images can be multi-megapixel, and decoding originals into
      // bitmaps for a 56px row balloons resident image memory (jetsam risk on
      // older iPhones) and causes scroll decode jank. The STORED ~200px
      // thumbnail is used when the photo has one (one batched signing request,
      // no per-photo transform bill); the on-demand transform only covers
      // photos without a thumbnail. See signListThumbnails.
      const round = await resolveListThumbnails(
        unresolvedIds,
        (ids) => readPrimaryPhotos(supabase, orgId, ids),
        signListThumbnails,
      );
      if (cancelled) return;
      if (!round.ok) {
        console.warn('item photos', round.message);
        return;
      }
      // null records "resolved, no photo" so a photoless item is asked about
      // exactly once; a photo that did not sign stays unresolved.
      setImages(round.value);
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId, unresolvedIds]);

  // N57: where the page's stock sits, in ONE batched read per page (never one
  // per card). A failed read records nothing: the cards show no rack line for
  // now and the next page view or pull-to-refresh asks again.
  const unreadPlaceIds = React.useMemo(
    () => pageItems.filter((it) => !places.has(it.id)).map((it) => it.id),
    [pageItems, places],
  );
  React.useEffect(() => {
    if (!orgId || unreadPlaceIds.length === 0) return;
    let cancelled = false;
    void (async () => {
      const read = await settleIdBatchRead(readPlaceHoldings(supabase, orgId, unreadPlaceIds));
      if (cancelled) return;
      if (!read.ok) {
        console.warn('item places', read.message);
        return;
      }
      setPlaces((prev) => {
        const next = new Map(prev);
        for (const id of unreadPlaceIds) next.set(id, read.value.get(id) ?? []);
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId, unreadPlaceIds]);

  const pageRows = React.useMemo<Item[]>(
    () =>
      pageItems.map((it) => {
        const url = images.get(it.id) ?? null;
        return url === it.imageUrl ? it : { ...it, imageUrl: url };
      }),
    [pageItems, images],
  );

  // Two-level display grouping (mobile twin of the web inventory table): first
  // collapse same-SKU placements into one header (Model B), then apply apparel
  // size-run grouping on top of the remaining singles. Run over the PAGE, which
  // by construction holds every member of every group on it — so the units it
  // rebuilds are exactly the units it was sliced from. Pure + tested in
  // lib/inventory-grouping.ts.
  const groupedRows = React.useMemo<GroupedRow[]>(
    () =>
      buildGroupedRows<Item>(pageRows, {
        expandedSizeRuns: expandedGroups,
        expandedSkuGroups,
        expandedExplicitGroups,
        placementLabelFor,
        groupPlacesFor,
        datasetIsTruncated: groupsCutShort,
      }),
    [
      pageRows,
      expandedGroups,
      expandedSkuGroups,
      expandedExplicitGroups,
      placementLabelFor,
      groupPlacesFor,
      groupsCutShort,
    ],
  );

  // After Group selected the list turns to the page that shows the new group
  // and scrolls its header into view, once this tab is on screen again (B58,
  // the web's B5); a group that does not form here moves nothing.
  const isFocused = useIsFocused();
  const { reveal: revealGroup, onScrollToIndexFailed: onRevealScrollFailed } =
    useDisplayGroupReveal({
      units,
      rows: groupedRows,
      page: pageView.page,
      groupsPerPage: GROUPS_PER_PAGE,
      onPageChange,
      listRef,
      focused: isFocused,
    });
  // N66: a live text-size change brings the Grid back to the cards that were
  // on screen; it kept its offset in points while every card changed height,
  // so other cards showed. The Table is unchanged.
  const keepGridPlace = useKeepGridPlace<GroupedRow>({
    listRef,
    scaleKey,
    columns: gridColumns,
    enabled: gridMode,
  });
  const onGridScrollFailed = React.useCallback(
    (info: { index: number; highestMeasuredFrameIndex: number; averageItemLength: number }) => {
      if (!keepGridPlace.onScrollToIndexFailed(info)) onRevealScrollFailed(info);
    },
    [keepGridPlace, onRevealScrollFailed],
  );

  // A grouping saved elsewhere (the review screen, the item screen): re-read
  // the memberships only. A display group changes nothing on a record, so the
  // rows in hand stay right. A Group selected names its group: shown once the
  // memberships that form it are set.
  React.useEffect(() => {
    if (!orgId) return;
    let live = true;
    const off = onDisplayGroupsChanged((revealId) => {
      void readDisplayGroups(supabase as never, orgId).then((next) => {
        if (!live) return;
        setDisplayGroups(next);
        if (revealId) revealGroup(revealId);
      });
    });
    return () => {
      live = false;
      off();
    };
  }, [orgId, revealGroup]);

  // P5: an explicit header says "N matching" under a search or a filter.
  const narrowed = listIsNarrowed(q, filter);

  const renderItem = React.useCallback(
    ({ item: row, index }: { item: GroupedRow; index: number }) => {
      if (row.kind === 'header') {
        return (
          <GroupHeaderRow
            key={`row-${scaleKey}`}
            baseName={row.baseName}
            total={row.total}
            sizeCount={row.sizeCount}
            groupId={row.groupId}
            countingUnit={row.countingUnit}
            expanded={expandedGroups.has(row.styleKey)}
            onToggle={() => toggleGroup(row.styleKey)}
            index={index}
            isLast={index === groupedRows.length - 1}
          />
        );
      }
      if (row.kind === 'explicit-header') {
        // Group selected (0400): a group with two or more of its records
        // here. Same card as a SKU group; it counts records, not placements,
        // and shows the first picture among its records (owner 2026-10-12,
        // overruling P5's "no cover"; none keeps the placeholder).
        return (
          <SkuGroupHeaderRow
            key={`row-${scaleKey}`}
            name={row.name}
            imageUrl={row.coverUrl}
            total={row.total}
            reorderPoint={row.reorderPoint}
            placementCount={row.recordCount}
            countLabel={GROUP_COPY.headerCount(row.recordCount, narrowed)}
            partial={row.partial}
            lifecycle={row.status}
            expected={row.expected}
            expanded={expandedExplicitGroups.has(row.groupId)}
            onToggle={() => toggleExplicitGroup(row.groupId)}
            index={index}
            isLast={index === groupedRows.length - 1}
            stacked={stackRows}
          />
        );
      }
      if (row.kind === 'sku-header') {
        return (
          <SkuGroupHeaderRow
            key={`row-${scaleKey}`}
            name={row.name}
            total={row.total}
            reorderPoint={row.reorderPoint}
            placementCount={row.placementCount}
            partial={row.partial}
            lifecycle={row.status}
            // Derived from the ROWS (every placement awaiting its first
            // receipt), not from filter.status: view state flips the instant
            // the filter is tapped while the rows lag a 250ms debounce plus a
            // fetch behind it, so a filter-derived pill badges the PREVIOUS
            // view's rows EXPECTED while their own children read OUT / OK.
            expected={row.expected}
            expanded={expandedSkuGroups.has(row.sku)}
            onToggle={() => toggleSkuGroup(row.sku)}
            index={index}
            isLast={index === groupedRows.length - 1}
            stacked={stackRows}
          />
        );
      }
      const itemRow = (
        <ItemRow
          key={`row-${scaleKey}`}
          item={row.item}
          placementLabel={row.placementLabel}
          groupChip={row.groupChip ?? null}
          addToGroupId={canEditItems && !selectMode ? (row.addToGroupId ?? null) : null}
          onAddToGroup={onAddToGroup}
          isLast={index === groupedRows.length - 1}
          index={index}
          onItemPress={onItemPress}
          selectMode={selectMode}
          onToggleSelect={onToggleSelect}
          stacked={stackRows}
        />
      );
      // First visible row doubles as the tour's "tap an item" spotlight.
      return index === 0 ? (
        <TourRowAnchor key={`row-${scaleKey}`}>{itemRow}</TourRowAnchor>
      ) : (
        itemRow
      );
    },
    [
      groupedRows.length,
      expandedGroups,
      toggleGroup,
      expandedSkuGroups,
      toggleSkuGroup,
      expandedExplicitGroups,
      toggleExplicitGroup,
      canEditItems,
      onAddToGroup,
      onItemPress,
      selectMode,
      onToggleSelect,
      stackRows,
      narrowed,
      scaleKey,
    ],
  );

  // The Grid draws the SAME grouped rows as photo cards (F13): the same
  // stored thumbnails, selection store and group toggles; stable callbacks
  // only, as the rows use. Group cards expand in place; members follow them.
  const renderGridItem = React.useCallback(
    ({ item: row }: { item: GroupedRow }) => {
      if (row.kind === 'header') {
        return (
          <GroupGridCell
            groupKey={row.styleKey}
            name={row.baseName}
            subtitle={sizeRunSubtitle(row.groupId, row.countingUnit, row.sizeCount, row.total)}
            places={row.places}
            stacked={stackRows}
            imageUrl={row.coverUrl}
            icon={Layers}
            total={row.total}
            pill={null}
            expanded={expandedGroups.has(row.styleKey)}
            width={gridCellW}
            onToggleGroup={toggleGroup}
          />
        );
      }
      if (row.kind === 'explicit-header' || row.kind === 'sku-header') {
        const explicit = row.kind === 'explicit-header';
        const count = explicit ? row.recordCount : row.placementCount;
        return (
          <GroupGridCell
            groupKey={explicit ? row.groupId : row.sku}
            name={row.name}
            subtitle={placementSubtitle(
              explicit ? GROUP_COPY.headerCount(row.recordCount, narrowed) : undefined,
              count,
            )}
            places={row.places}
            stacked={stackRows}
            imageUrl={row.coverUrl}
            icon={Layers}
            total={row.total}
            partialTotal={row.partial ? row.total : undefined}
            pill={stockPill({
              expected: row.expected,
              lifecycle: row.status,
              quantity: row.total,
              reorderPoint: row.reorderPoint,
            })}
            expanded={
              explicit ? expandedExplicitGroups.has(row.groupId) : expandedSkuGroups.has(row.sku)
            }
            width={gridCellW}
            onToggleGroup={explicit ? toggleExplicitGroup : toggleSkuGroup}
          />
        );
      }
      // N57: an expanded SKU-group placement (it has a placement label) shows
      // no SKU (its header has it): its rack goes in the place line and its
      // charter or site in the site line, which stack and wrap at the largest
      // text sizes. Every other card: its SKU, then the rack and its warehouse.
      const placement = row.placementLabel !== null;
      return (
        <PhotoGridCell
          item={row.item}
          id={row.item.id}
          name={row.item.name}
          sub={placement ? null : row.item.sku}
          place={placeFor(row.item)}
          site={placement ? placementSiteFor(row.item) : siteFor(row.item)}
          stacked={stackRows}
          imageUrl={row.item.imageUrl ?? null}
          icon={LIST_GLYPH_ICON[itemListGlyph(row.item)]}
          quantity={row.item.quantity_on_hand}
          pill={stockPillFor(row.item)}
          width={gridCellW}
          selectMode={selectMode}
          onItemPress={onItemPress}
          onToggleSelect={onToggleSelect}
        />
      );
    },
    [
      expandedGroups,
      toggleGroup,
      expandedSkuGroups,
      toggleSkuGroup,
      expandedExplicitGroups,
      toggleExplicitGroup,
      gridCellW,
      narrowed,
      selectMode,
      onItemPress,
      onToggleSelect,
      placeFor,
      placementSiteFor,
      siteFor,
      stackRows,
    ],
  );

  // N79: the list's own header at the accessibility sizes: the eyebrow and
  // title (Classic; Liquid Glass draws the title in the nav) and the
  // truncation note, in the words and order they have when pinned.
  const scrollingHead = React.useMemo(
    () => (
      <View style={{ paddingTop: 9, paddingBottom: 6 }}>
        {lg ? null : (
          <Eyebrow key={`eyebrow-${scaleKey}`}>
            {listFailed
              ? 'INVENTORY · ITEMS'
              : `INVENTORY · ${datasetRowCount.toLocaleString()} ITEMS`}
          </Eyebrow>
        )}
        {lg ? null : (
          <Display key={`title-${scaleKey}`} size={34} style={{ marginTop: 12 }}>
            Items
            <Em>.</Em>
          </Display>
        )}
        {truncated ? <TruncatedNote loadedRowCount={loadedRowCount} serverRowCount={serverRowCount} /> : null}
        {truncated && pagedFirstFailed ? <PagedRestNote /> : null}
      </View>
    ),
    [
      lg,
      scaleKey,
      listFailed,
      datasetRowCount,
      truncated,
      loadedRowCount,
      serverRowCount,
      pagedFirstFailed,
    ],
  );

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LOOKUP.nav : styles.topbar}>
          <View
            style={
              lg ? GLASS_LOOKUP.navGroup : { flexDirection: 'row', alignItems: 'center', gap: 2 }
            }
          >
            <IconChip
              icon={ArrowLeft}
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/');
              }}
              accessibilityLabel="Back"
              minTap
            />
            <IconChip icon={Menu} onPress={openDrawer} accessibilityLabel="Open menu" minTap />
          </View>
          {/* Liquid Glass: the board's large title inline in the nav at 30pt
              (iOS-Lookup: .ios-large.f1 before the nav's circles). */}
          {lg ? (
            <Display
              key={`title-${scaleKey}`}
              size={GLASS_LOOKUP_NAV_TITLE}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={GLASS_LOOKUP.navTitle}
              accessibilityRole="header"
            >
              Items
            </Display>
          ) : null}
          <View
            style={
              lg ? GLASS_LOOKUP.navGroup : { flexDirection: 'row', alignItems: 'center', gap: 2 }
            }
          >
            {selectAny ? (
              <IconChip
                icon={selectMode ? Check : ListChecks}
                onPress={() => setSelectMode((v) => !v)}
                accessibilityLabel={selectMode ? 'Done selecting' : 'Select items'}
                minTap
              />
            ) : null}
            {canCreateItems ? (
              <View ref={addTargetRef} collapsable={false}>
                <IconChip
                  icon={Plus}
                  onPress={() => router.push('/item/new')}
                  accessibilityLabel="New item"
                  minTap
                />
              </View>
            ) : null}
          </View>
        </View>
        <View style={lg ? GLASS_LOOKUP.head : styles.head}>
          {/* Counts inventory_items ROWS. It said "SKUS", which under Model B
              (mig 0234: one SKU is one row PER charter/bin) is a different and
              smaller number — the same misnaming the Books eyebrow already
              fixed. The list now holds the whole set, so this is an exact count
              of it; when truncated it quotes the server's count and the line
              below says the list is showing less than that. A failed read
              holds no rows, so it quotes no count rather than "0". */}
          {/* Liquid Glass says the count under the search field, as the board. */}
          {lg ? null : headScrolls ? null : (
            <Eyebrow key={`eyebrow-${scaleKey}`}>
              {listFailed
                ? 'INVENTORY · ITEMS'
                : `INVENTORY · ${datasetRowCount.toLocaleString()} ITEMS`}
            </Eyebrow>
          )}
          {/* Liquid Glass draws the title in the nav, as the board. */}
          {lg ? null : headScrolls ? null : (
            <Display key={`title-${scaleKey}`} size={34} style={{ marginTop: 12 }}>
              Items
              <Em>.</Em>
            </Display>
          )}
          <View style={{ marginTop: lg ? 0 : 10 }}>
            {inventoryTour ? <MobileTour tour={inventoryTour} /> : null}
          </View>
        </View>

        <View
          key={`search-${scaleKey}`}
          style={
            lg
              ? GLASS_LOOKUP.searchArea
              : { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8 }
          }
        >
          {/* The shared input look: the card fill and the stronger border (a
              control must not rely on a hairline alone), the muted-ink icon
              and placeholder (the faint ink4 held the placeholder under AA). */}
          <View
            ref={searchTargetRef}
            collapsable={false}
            style={[
              styles.searchBox,
              { backgroundColor: c.card, borderColor: c.hair2 },
              lg && glassSearchBox(lg),
            ]}
          >
            <Search size={lg ? 20 : 16} color={c.ink3} strokeWidth={lg ? 1.8 : 1.4} />
            <TextInput
              value={q}
              onChangeText={setQ}
              placeholder="Search SKU, name, or scan…"
              placeholderTextColor={c.ink3}
              // The placeholder's words name the field only while it holds
              // text, so VoiceOver still says what the field is once something
              // is typed in it. An empty field takes no name: iOS reads its
              // placeholder there, and a name as well would say it twice.
              accessibilityLabel={q.length > 0 ? 'Search SKU, name, or scan…' : undefined}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={false}
              returnKeyType="search"
              onSubmitEditing={() => Keyboard.dismiss()}
              style={[
                styles.searchInput,
                { color: c.ink, fontFamily: FONT.displayRegular },
                lg && glassSearchInput(lg),
              ]}
            />
            <FilterButton onPress={() => setSheetOpen(true)} count={filterCount} />
            <Pressable
              onPress={() => router.push('/scan')}
              style={({ pressed }) => [styles.scanFrame, { opacity: pressed ? 0.5 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel="Open scanner"
            >
              <Barcode
                size={lg ? 20 : 18}
                color={lg ? lg.g.accentText : c.ink}
                strokeWidth={lg ? 1.8 : 1.6}
              />
            </Pressable>
          </View>

          {/* Table / Grid (F13): the web's words; the list is the default. */}
          <ListViewToggle mode={listView} onChange={onListViewChange} />

          {/* The board's count line (.ios-sub num): the rows the list holds. */}
          {lg ? (
            <GlassSubline style={GLASS_LOOKUP.count}>
              {listFailed ? 'Items' : glassCountLine(datasetRowCount, 'item', 'items')}
            </GlassSubline>
          ) : null}

          <ActiveFilterPill
            state={filter}
            onClear={() => setFilter(EMPTY_FILTER_STATE)}
            lookups={{ categories: categoryMap, locations: locationMap, charters: charterMap }}
          />

          {scopeMessage ? (
            <Body muted size={11.5} style={{ marginTop: 8 }}>
              {scopeMessage}
            </Body>
          ) : null}

          {/* Growth degrades HONESTLY. Past the server's row cap the set in
              hand is genuinely a prefix, so the list says so here and marks
              every collapsed header, instead of quietly showing short totals.
              Unreachable at today's volumes — it exists so it never becomes
              reachable silently.

              BOTH numbers describe the SAME population: the rows the server
              returned, against the exact count over the same predicates. This
              used to divide `items.length` — which the client-side 'low' pass
              has already narrowed — by that pre-'low' count, so under the LOW
              view the sentence stated a ratio between two different sets. */}
          {truncated && !headScrolls ? (
            <TruncatedNote loadedRowCount={loadedRowCount} serverRowCount={serverRowCount} />
          ) : null}
          {truncated && !headScrolls && pagedFirstFailed ? <PagedRestNote /> : null}

          {/* A READ that failed is not an empty inventory. Shown here rather
              than left to the list's own "No items match." so a refused
              select — the shape a mobile build takes when it is ahead of the
              database — is visible instead of looking like a clean org. */}
          {noWorkspace ? (
            notInWorkspace ? null : (
              <Body size={11.5} color={c.warnText} style={{ marginTop: 8 }}>
                {NO_WORKSPACE_LINE}
              </Body>
            )
          ) : loadError !== null ? (
            <Body size={11.5} color={c.warnText} style={{ marginTop: 8 }}>
              {`Could not load items: ${loadError}. Pull to retry — if the app was just updated, the server may still be catching up.`}
            </Body>
          ) : null}
        </View>
      </SafeAreaView>

      {loading && !noWorkspace ? (
        <ItemListSkeleton count={8} />
      ) : (
        <FlatList
          // numColumns cannot change on a mounted list: a new mode or column
          // count mounts a fresh one. A new text size does too in the Grid
          // (N66, walk D): a kept list kept the old card heights, and the
          // jump back to the same cards fell short at the end of a page.
          key={`list-${gridMode ? `grid-${gridColumns}-${scaleKey}` : 'list'}`}
          ref={listRef}
          data={groupedRows}
          keyExtractor={gridMode ? gridKeyExtractor : keyExtractor}
          numColumns={gridMode ? gridColumns : 1}
          columnWrapperStyle={gridMode && gridColumns > 1 ? gridColumnWrapperStyle : undefined}
          contentContainerStyle={{
            paddingHorizontal: lg ? 16 : 20,
            // N93: a one-column Grid has no column wrapper to space its
            // cards, so the list spaces them.
            ...(gridMode && gridColumns === 1 ? { gap: GRID_GAP } : null),
            // In select mode the bar floats 12pt above the tab bar: the list
            // ends 12pt above the bar, so the pager under the last row is
            // never hidden behind it (it was: the bar covered about 45pt).
            paddingBottom: tabBarHeight + 24 + (selectMode ? selectBarHeight : 0),
          }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.ink} />
          }
          ListEmptyComponent={
            /* A failed read leaves no rows: neither "No items match." (it
               would contradict the banner above) nor the tour's ghost row.
               Ghost only for a genuinely empty org — an empty SEARCH result
               must not claim the org has no items yet. Both states take the
               Books tab's look (its twin), the words unchanged. */
            notInWorkspace ? (
              <View key={`empty-${scaleKey}`} style={styles.empty}>
                <Body style={{ textAlign: 'center' }}>{NOT_IN_WORKSPACE_COPY}</Body>
              </View>
            ) : listFailed ? (
              <View key={`empty-${scaleKey}`} style={styles.empty}>
                <Display size={18}>Items did not load.</Display>
                <Body muted style={{ marginTop: 6, textAlign: 'center' }}>
                  Pull down to try again.
                </Body>
              </View>
            ) : tourActive && datasetRowCount === 0 && !q.trim() && filterCount === 0 ? (
              <SampleItemRow key={`empty-${scaleKey}`} />
            ) : (
              <View key={`empty-${scaleKey}`} style={styles.empty}>
                <Display size={18}>No items match.</Display>
                <Body muted style={{ marginTop: 6, textAlign: 'center' }}>
                  Adjust filters or add items from the web app.
                </Body>
              </View>
            )
          }
          ListHeaderComponent={headScrolls ? scrollingHead : listHeader}
          ListFooterComponent={
            /* Every number here describes what this page ACTUALLY renders:
               pages are counted in GROUPS and the row range comes from the
               slice, because group-whole pages hold a variable number of
               rows and `page × pageSize` would be a fiction. */
            paged.walk ? (
              <PagedFooter
                key={`pager-${scaleKey}`}
                shown={items.length}
                walk={paged.walk}
                searchCut={pagedSearchCut}
                onLoadMore={paged.loadMore}
                onStartAgain={paged.startAgain}
              />
            ) : (
              <Paginator
                key={`pager-${scaleKey}`}
                page={pageView.page}
                pageCount={pageView.pageCount}
                rangeStart={pageView.rangeStart}
                rangeEnd={pageView.rangeEnd}
                total={pageView.totalRows}
                onPageChange={onPageChange}
              />
            )
          }
          renderItem={gridMode ? renderGridItem : renderItem}
          onScrollToIndexFailed={onGridScrollFailed}
          onViewableItemsChanged={gridMode ? keepGridPlace.onViewableItemsChanged : undefined}
          viewabilityConfig={gridMode ? keepGridPlace.viewabilityConfig : undefined}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          windowSize={9}
          removeClippedSubviews={Platform.OS === 'android'}
        />
      )}

      <FilterSheet
        visible={sheetOpen}
        onDismiss={() => setSheetOpen(false)}
        state={filter}
        onChange={setFilter}
        categories={categories}
        locations={locations}
        charters={charters}
      />

      <CountSelectBar
        visible={selectMode}
        bottomInset={tabBarHeight}
        onHeight={setSelectBarHeight}
      />
    </View>
  );
}

/** The icon for each placeholder kind. Which kind a row gets is decided in
 *  lib/item-list-glyph.ts: the book glyph is for books (item_type 'book', or
 *  a category named "Books"), not for a "Chromebooks" category. */
const LIST_GLYPH_ICON: Record<ItemListGlyph, LucideIcon> = {
  book: BookMarked,
  equipment: Layers,
  supplies: Box,
  generic: Package,
};

/** Collapsible size-run header row — one per run of same-base sized items
 *  (e.g. "ACE - Pink Shirt", 3 sizes). Tapping toggles the run's member rows. */
const GroupHeaderRow = React.memo(function GroupHeaderRow({
  baseName,
  total,
  sizeCount,
  groupId,
  countingUnit,
  expanded,
  onToggle,
  index,
  isLast,
}: {
  baseName: string;
  total: number;
  sizeCount: number;
  groupId: string | null;
  countingUnit: string | null;
  expanded: boolean;
  onToggle: () => void;
  index: number;
  isLast: boolean;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const subtitle = sizeRunSubtitle(groupId, countingUnit, sizeCount, total);
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={`${expanded ? 'Collapse' : 'Expand'} ${baseName}, ${subtitle}`}
      style={({ pressed }) =>
        // Liquid Glass: the run's header is a row of the one grouped surface
        // (the second card fill marks it as a header beside the chevron).
        lg
          ? [
              glassGroupRow(lg, { first: index === 0, last: isLast, header: true }),
              GLASS_LOOKUP.header,
              { opacity: pressed ? 0.7 : 1 },
            ]
          : {
              // Same continuous-card border model as ItemRow so headers sit flush in
              // the list. The recessed fill (sunk) and the chevron mark them as a
              // group (DESIGN-SPEC 6.21); paper2 is the card colour in dark mode, so
              // the header did not show there.
              backgroundColor: c.sunk,
              borderTopWidth: index === 0 ? 1 : 0,
              borderBottomWidth: 1,
              borderLeftWidth: 1,
              borderRightWidth: 1,
              borderColor: c.hair,
              borderTopLeftRadius: index === 0 ? 10 : 0,
              borderTopRightRadius: index === 0 ? 10 : 0,
              borderBottomLeftRadius: isLast ? 10 : 0,
              borderBottomRightRadius: isLast ? 10 : 0,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingVertical: 15,
              paddingHorizontal: 14,
              opacity: pressed ? 0.7 : 1,
            }
      }
    >
      {/* Muted ink, not ink4: the chevron says open or closed, and ink4 is
          under 3:1 on the recessed fill in light mode. */}
      <ChevronRight
        size={18}
        color={c.ink3}
        strokeWidth={1.8}
        style={{ transform: [{ rotate: expanded ? '90deg' : '0deg' }] }}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        {/* Dynamic Type: unbounded. The row is paddingVertical-based, so it
            grows for free — any line ceiling here is pure loss, and the name
            is content (plan §3), not chrome. */}
        <Mono
          color={c.ink}
          size={15.5}
          style={lg ? glassFamilyTitle(lg) : { fontFamily: FONT.display, letterSpacing: -0.19 }}
        >
          {baseName}
        </Mono>
        <Mono
          size={11.5}
          color={c.ink3}
          tracking={0.04}
          style={lg ? glassRowSub(lg) : { marginTop: 4 }}
        >
          {subtitle}
        </Mono>
      </View>
      <Mono size={15} color={c.ink} style={lg ? glassQuantity(lg) : rowStyles.quantity}>
        {total}
      </Mono>
    </Pressable>
  );
});

/**
 * Collapsible SKU-group header row — one per SKU that has MORE than one
 * placement (Model B: a single SKU can be several inventory_items rows, one per
 * charter/bin/warehouse). Shows the SKU's SUMMED on-hand and rolled-up status;
 * tapping expands the individual placement rows (each opens its own item).
 * DISPLAY ONLY — `total` is a read-time sum, never a written record.
 */
const SkuGroupHeaderRow = React.memo(function SkuGroupHeaderRow({
  name,
  imageUrl,
  total,
  reorderPoint,
  placementCount,
  countLabel,
  partial,
  lifecycle,
  expected,
  expanded,
  onToggle,
  index,
  isLast,
  stacked,
}: {
  name: string;
  /**
   * Group selected (0400): an explicit group's picture, the first among its
   * records (null: none, the placeholder glyph). Owner 2026-10-12: a group's
   * header shows it. Absent (a SKU header): no thumb, as before.
   */
  imageUrl?: string | null;
  total: number;
  reorderPoint: number;
  placementCount: number;
  /** Group selected (0400): an explicit group's header counts RECORDS ("3
   *  records"), not placements. Absent: "N placement(s)". */
  countLabel?: string;
  /** True when these figures cover the LOADED rows only — the Items list is
   *  page-replace paginated and the 'low' view narrows client-side, so a
   *  header's sum can be short. Disclosed on its face ("≥N", "N placements
   *  shown") rather than passed off as the SKU's stock. */
  partial: boolean;
  lifecycle: 'active' | 'archived' | 'discontinued';
  /** Expected view (mig 0277): header pill reads EXPECTED instead of OUT. */
  expected: boolean;
  expanded: boolean;
  onToggle: () => void;
  index: number;
  isLast: boolean;
  /** Dynamic Type: past the shared stack threshold the name takes its own
   *  full-width line above the quantity + pill. See `rowStyles.bodyStacked`. */
  stacked: boolean;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  // The SAME ladder the rows below run (lib/expected-items.ts, shared with the
  // Books list) — the header's inputs are the group's rolled-up lifecycle and
  // summed quantity, so it can only differ from a child where the NUMBERS
  // differ, never because the two ran different rules.
  const badge = stockPill({ expected, lifecycle, quantity: total, reorderPoint });
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={`${expanded ? 'Collapse' : 'Expand'} ${name}, ${
        placementSubtitle(countLabel, placementCount)
      }${partial ? ` shown, at least ${total} on hand` : ''}`}
      style={({ pressed }) =>
        lg
          ? [
              glassGroupRow(lg, { first: index === 0, last: isLast, header: true }),
              GLASS_LOOKUP.header,
              { opacity: pressed ? 0.7 : 1 },
            ]
          : {
              // The header recipe: the recessed fill (see GroupHeaderRow).
              backgroundColor: c.sunk,
              borderTopWidth: index === 0 ? 1 : 0,
              borderBottomWidth: 1,
              borderLeftWidth: 1,
              borderRightWidth: 1,
              borderColor: c.hair,
              borderTopLeftRadius: index === 0 ? 10 : 0,
              borderTopRightRadius: index === 0 ? 10 : 0,
              borderBottomLeftRadius: isLast ? 10 : 0,
              borderBottomRightRadius: isLast ? 10 : 0,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingVertical: 15,
              paddingHorizontal: 14,
              opacity: pressed ? 0.7 : 1,
            }
      }
    >
      <ChevronRight
        size={18}
        color={c.ink3}
        strokeWidth={1.8}
        style={{ transform: [{ rotate: expanded ? '90deg' : '0deg' }] }}
      />
      {imageUrl !== undefined ? (
        <Thumb size={lg ? GLASS_LOOKUP_THUMB : 56} imageUrl={imageUrl} />
      ) : null}
      <View style={stacked ? rowStyles.bodyStacked : [rowStyles.bodyRow, rowStyles.bodyRowTight]}>
        <View style={stacked ? rowStyles.nameColStacked : rowStyles.nameCol}>
          {/* Dynamic Type: unbounded, like the placement rows this header
              expands to and like the size-run header above. The row is
              paddingVertical-based, so it grows for free; any line ceiling is
              pure loss, and it is exactly what still truncated the title on
              the line the stacked layout hands it the full width. */}
          <Mono
            color={c.ink}
            size={15.5}
            style={lg ? glassFamilyTitle(lg) : { fontFamily: FONT.display, letterSpacing: -0.19 }}
          >
            {name}
          </Mono>
          <Mono
            size={11.5}
            color={c.ink3}
            tracking={0.04}
            style={lg ? glassRowSub(lg) : { marginTop: 4 }}
          >
            {countLabel ?? `${placementCount} placement${placementCount === 1 ? '' : 's'}`}
            {partial ? ' shown' : ''}
          </Mono>
        </View>
        <View style={[rowStyles.trailingCol, stacked && rowStyles.trailingColStacked]}>
          <Mono size={15} color={c.ink} style={lg ? glassQuantity(lg) : rowStyles.quantity}>
            {/* A sum over the loaded rows only is marked with a leading ≥
                rather than presented as the SKU's stock. */}
            {partial ? `≥${total}` : total}
          </Mono>
          <Pill status={badge.status}>{badge.label}</Pill>
        </View>
      </View>
    </Pressable>
  );
});

const ItemRow = React.memo(function ItemRow({
  item,
  placementLabel,
  groupChip,
  addToGroupId,
  onAddToGroup,
  isLast,
  index,
  onItemPress,
  selectMode,
  onToggleSelect,
  stacked,
}: {
  item: Item;
  /** When set (an expanded SKU-group placement), replaces the SKU secondary
   *  line with a charter/location label so same-SKU placements read apart. */
  placementLabel?: string | null;
  /** Group selected (0400): "In group <name>" (its group has only it here) or
   *  "Same SKU as records in <name>"; null otherwise. */
  groupChip?: string | null;
  /** With the second chip, for an editor: the group "Add to group" opens the
   *  review on. Null hides the button. */
  addToGroupId?: string | null;
  onAddToGroup?: (itemId: string, groupId: string) => void;
  isLast: boolean;
  index: number;
  onItemPress: (id: string) => void;
  selectMode: boolean;
  onToggleSelect: (item: Item) => void;
  /** Dynamic Type: past the shared stack threshold the name takes its own
   *  full-width line above the quantity + pill. See `rowStyles.bodyStacked`. */
  stacked: boolean;
}) {
  const { c } = useTheme();
  const lg = useGlass();
  const picked = useIsPicked(item.id);
  // EXPECTED (awaiting first receipt) replaces OUT for PO-created phantoms —
  // they were never delivered, so "Out of stock" is the exact misreading this
  // feature exists to prevent. Pure + tested in lib/expected-items.ts.
  const pill = stockPillFor(item);
  const Icon = LIST_GLYPH_ICON[itemListGlyph(item)];
  return (
    <View
      style={
        // Liquid Glass: one grouped surface down the list (.ios-group), a
        // ticked row on the selection fill.
        lg
          ? glassGroupRow(lg, { first: index === 0, last: isLast, picked })
          : {
              // A picked row takes the accent wash, the web's selected row
              // (DESIGN-SPEC 6.21); the ticked box is its cue beyond colour. It was
              // paper2, which is the card colour in dark mode.
              backgroundColor: picked ? c.accentWash : c.card,
              borderTopWidth: index === 0 ? 1 : 0,
              borderBottomWidth: 1,
              borderLeftWidth: 1,
              borderRightWidth: 1,
              borderColor: c.hair,
              borderTopLeftRadius: index === 0 ? 10 : 0,
              borderTopRightRadius: index === 0 ? 10 : 0,
              borderBottomLeftRadius: isLast ? 10 : 0,
              borderBottomRightRadius: isLast ? 10 : 0,
            }
      }
    >
      <Pressable
        onPress={() => (selectMode ? onToggleSelect(item) : onItemPress(item.id))}
        // In select mode the whole row is the checkbox (D29): VoiceOver says
        // "checkbox" and whether it is ticked, from the same per-row
        // subscription that draws the box. Outside it the row opens the item,
        // so it is announced as a button (it had no role at all).
        accessibilityRole={selectMode ? 'checkbox' : 'button'}
        accessibilityState={selectMode ? { checked: picked } : undefined}
        // Add to group sits inside this Pressable, so VoiceOver cannot reach
        // it as its own element (P4): the row carries it as an action, and
        // 'activate' keeps a double tap doing what a tap does.
        accessibilityActions={groupRowAccessibilityActions(!!(addToGroupId && onAddToGroup))}
        onAccessibilityAction={(e) =>
          runGroupRowAccessibilityAction(e.nativeEvent.actionName, {
            activate: () => (selectMode ? onToggleSelect(item) : onItemPress(item.id)),
            addToGroup: () => {
              if (addToGroupId && onAddToGroup) onAddToGroup(item.id, addToGroupId);
            },
          })
        }
        style={({ pressed }) => [
          lg ? GLASS_LOOKUP.row : rowStyles.row,
          { opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <Thumb
          size={lg ? GLASS_LOOKUP_THUMB : 56}
          icon={Icon}
          imageUrl={item.imageUrl ?? null}
          recyclingKey={item.id}
        />
        <View style={stacked ? rowStyles.bodyStacked : rowStyles.bodyRow}>
          <View style={stacked ? rowStyles.nameColStacked : rowStyles.nameCol}>
            <Mono
              color={c.ink}
              size={15.5}
              tracking={0}
              style={lg ? glassRowTitle(lg) : { fontFamily: FONT.display, letterSpacing: -0.19 }}
            >
              {item.name}
            </Mono>
            <Mono
              size={11.5}
              color={c.ink3}
              tracking={0.04}
              numberOfLines={1}
              style={lg ? glassRowSub(lg) : { marginTop: 4 }}
            >
              {placementLabel ?? item.sku}
            </Mono>
            {groupChip ? (
              // Content, so uncapped: it wraps under the name at any size.
              <View style={rowStyles.chipLine}>
                <Mono
                  size={10.5}
                  color={c.ink3}
                  tracking={0.02}
                  style={lg ? glassRowSub(lg) : undefined}
                >
                  {groupChip}
                </Mono>
                {addToGroupId && onAddToGroup ? (
                  <Pressable
                    onPress={() => onAddToGroup(item.id, addToGroupId)}
                    accessibilityRole="button"
                    accessibilityLabel={`${GROUP_COPY.addToGroup}: ${item.name}`}
                    style={({ pressed }) => [
                      rowStyles.addToGroupFrame,
                      { opacity: pressed ? 0.6 : 1 },
                    ]}
                  >
                    <View style={[rowStyles.addToGroup, { borderColor: c.hair2 }]}>
                      <Mono
                        size={10.5}
                        color={c.ink}
                        tracking={0.02}
                        style={lg ? glassPillLabel(lg) : undefined}
                      >
                        {GROUP_COPY.addToGroup}
                      </Mono>
                    </View>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
          <View style={[rowStyles.trailingCol, stacked && rowStyles.trailingColStacked]}>
            <Mono size={15} color={c.ink} style={lg ? glassQuantity(lg) : rowStyles.quantity}>
              {item.quantity_on_hand}
            </Mono>
            <Pill status={pill.status}>{pill.label}</Pill>
          </View>
        </View>
        {/* The shared box (P2.5b), 22pt as the circle it replaces, so the
            select-mode width TRAILING_COLUMN_MAX_WIDTH assumes still holds. A
            mark, not a Checkbox: the row above is the one control. */}
        {selectMode ? (
          <View style={{ marginLeft: 2 }}>
            <CheckboxMark checked={picked} />
          </View>
        ) : null}
      </Pressable>
      {!isLast ? <Hair inset={lg ? GLASS_LOOKUP_SEPARATOR_INSET : 86} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The chips' 44pt frames (IconChip minTap) are 3pt wider than the 38pt chip
  // on every side, so the bar takes 3pt off its padding (12, 8) and what sits
  // under it 3pt off its top: the chips and the title sit where they did (gap between chips 8 -> 2).
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  head: {
    paddingHorizontal: 20,
    paddingTop: 9,
    paddingBottom: 4,
  },
  // Dynamic Type: minHeight, not height — the box has to be able to grow with
  // the typed text. `height: '100%'` on the input is deliberately absent: it
  // pins the text frame to the (now growing) box and clips the glyphs and the
  // caret with no way to recover. minHeight keeps the 44pt tap target.
  searchBox: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 4,
    // The shared Field's corner (RADIUS.tile), so the phone's inputs match.
    borderRadius: RADIUS.tile,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 14.5,
    minHeight: 36,
    letterSpacing: -0.17,
  },
  // Open scanner's target: a real 44pt frame around the 18pt icon (it was the
  // icon plus an 8pt slop, 34pt). The frame takes the box's 4pt top and bottom
  // padding and 13pt of its right padding, so the icon stays where it was, and
  // only 4pt of the gap before it, which keeps it clear of the filter
  // button's own 6pt slop.
  scanFrame: {
    minWidth: 44,
    minHeight: 44,
    marginVertical: -4,
    marginLeft: -4,
    marginRight: -13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: {
    padding: 32,
    alignItems: 'center',
  },
});

const rowStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  /**
   * Dynamic Type: the trailing quantity + status-pill column. RN defaults to
   * `flexShrink: 0`, so at AX sizes this column claims its full intrinsic
   * width and the `flex: 1, minWidth: 0` name column beside it collapses to a
   * few characters per line. A ceiling plus `flexShrink` keeps the item name —
   * the thing the picker is actually reading — over half the row.
   *
   * The ceiling is a POINT value, never a percentage. It used to be `'40%'`,
   * which was correct only while this column was a direct child of the row: a
   * percentage resolves against its CURRENT parent, so nesting it inside
   * `bodyRow` silently re-based it on a box that already excludes the thumb,
   * the select-mode slot and the gaps. Measured on the real files, that turned
   * 128pt into 100pt (84pt in select mode) on a 393pt screen and 128 into 77
   * on a 375pt one — under the 85.6pt an 8-character `ARCHIVED` / `EXPECTED`
   * pill needs at DEFAULT size. See `TRAILING_COLUMN_MAX_WIDTH`.
   */
  trailingCol: {
    alignItems: 'flex-end',
    gap: 6,
    maxWidth: TRAILING_COLUMN_MAX_WIDTH,
    flexShrink: 1,
  },
  /**
   * Dynamic Type: the name and the trailing column, side by side then stacked.
   *
   * `Sunglasse/s` and `Perfum/e` are a WIDTH defect, not a text one — iOS only
   * breaks inside a word when the word cannot fit its container at any break
   * opportunity, and RN exposes no `overflow-wrap`. Measured on a 393pt screen:
   * the FlatList spends 20pt of padding a side, leaving a 353pt row card whose
   * 1pt borders and 16pt padding a side leave 319pt of content; the 56pt thumb
   * and the 14pt gap after it take 70pt more, so the name and the trailing
   * column share 249pt (211pt in select mode, which costs another gap, a 22pt
   * checkbox and its 2pt margin). Held side by side at AX3 the trailing column
   * would take its full 106pt ceiling, leaving the name ~129pt against the
   * ~177pt `Sunglasses` needs at 15.5 × 2.286 — it cannot fit, so iOS breaks
   * the glyph run.
   *
   * Past the shared `shouldStackRow` threshold the two become a column: the
   * name gets the whole 249pt (211pt in select mode) and the quantity + pill
   * move to their own line under it. No cap, no truncation, no soft hyphens in
   * the data — just the width the word needs. Same threshold as every other
   * stacking decision in this pass; deliberately NOT a second breakpoint.
   */
  bodyRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  /**
   * The SKU-group header runs a 10pt gap, not the 14pt the placement rows use
   * — its leading glyph is an 18pt chevron, not a 56pt thumb. Its name and
   * trailing column were direct children of that row and inherited it; moving
   * them into `bodyRow` handed them bodyRow's 14 and pushed the header's
   * quantity 4pt off the alignment it had always held with the rows below it.
   */
  bodyRowTight: { gap: 10 },
  bodyStacked: {
    flex: 1,
    minWidth: 0,
    gap: 8,
  },
  nameCol: { flex: 1, minWidth: 0 },
  // In a column parent `flex: 1` would divide HEIGHT; stretch gives the width.
  nameColStacked: { minWidth: 0 },
  // Once stacked, the quantity + pill read left-to-right on their own line and
  // must NOT keep the 40% ceiling (they own the full width now). `flexWrap`
  // lets a long pill label drop below the quantity rather than squeeze it.
  trailingColStacked: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    maxWidth: '100%',
  },
  // The on-hand figure: mono with tabular numerals (the reference's quantity
  // face), so the figures line up down the list. Content, so uncapped.
  quantity: {
    letterSpacing: 0,
    fontVariant: ['tabular-nums'],
  },
  // Group selected (0400): the chip line under a record's SKU, wrapping.
  chipLine: {
    marginTop: 4,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  // Add to group's target: a 44pt frame around the 32pt pill. It was the pill
  // plus a 6pt hitSlop, and a slop never reaches past the chip line it sits
  // in, so the target was 32pt. A row with the pill grows by the frame's
  // 12pt rather than borrow it from its neighbours with negative margins,
  // which would put the pill over the SKU line once large text grows it.
  addToGroupFrame: {
    minHeight: 44,
    justifyContent: 'center',
  },
  // The pill: the stronger border, as for the app's other secondary controls.
  addToGroup: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderWidth: 1,
    borderRadius: 999,
  },
});

/**
 * Measurable wrapper marking the first list row as the tour's
 * "tap an item" spotlight target (collapsable=false keeps the native
 * view alive for measureInWindow on Android).
 */
function TourRowAnchor({ children }: { children: React.ReactNode }) {
  const ref = useTourTarget('inventory-first-row');
  return (
    <View ref={ref} collapsable={false}>
      {children}
    </View>
  );
}

/**
 * Ghost row for brand-new orgs (owner request 2026-07-11): when the tour
 * runs on an EMPTY list, "tap an item" would point at nothing — so we show
 * a clearly-labeled sample row for the spotlight to land on. Client-side
 * only, never written to the database; it disappears with the tour.
 */
function SampleItemRow() {
  const { c } = useTheme();
  const lg = useGlass();
  const ref = useTourTarget('inventory-first-row');
  // Rendered once, off the list, so it reads the scale directly — but it is a
  // visual clone of ItemRow and has to stack with it, or the tour spotlights
  // the very fracture this pass fixed.
  const { fontScale } = useWindowDimensions();
  const stacked = shouldStackRow(fontScale);
  return (
    <View ref={ref} collapsable={false}>
      <View
        style={
          lg
            ? glassCardStyle(lg)
            : {
                backgroundColor: c.card,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: c.hair,
                borderRadius: 10,
              }
        }
      >
        <View style={lg ? GLASS_LOOKUP.row : rowStyles.row}>
          <Thumb
            size={lg ? GLASS_LOOKUP_THUMB : 56}
            icon={Box}
            imageUrl={null}
            recyclingKey="sample"
          />
          <View style={stacked ? rowStyles.bodyStacked : rowStyles.bodyRow}>
            <View style={stacked ? rowStyles.nameColStacked : rowStyles.nameCol}>
              <Mono
                color={c.ink}
                size={15.5}
                tracking={0}
                style={lg ? glassRowTitle(lg) : { fontFamily: FONT.display, letterSpacing: -0.19 }}
              >
                Acer Chromebook 511
              </Mono>
              <Mono
                size={11.5}
                color={c.ink3}
                tracking={0.04}
                numberOfLines={1}
                style={lg ? glassRowSub(lg) : { marginTop: 4 }}
              >
                SAMPLE-001 · example item
              </Mono>
            </View>
            <View style={[rowStyles.trailingCol, stacked && rowStyles.trailingColStacked]}>
              <Mono size={15} color={c.ink} style={lg ? glassQuantity(lg) : rowStyles.quantity}>
                25
              </Mono>
              <Pill status="ok">SAMPLE</Pill>
            </View>
          </View>
        </View>
      </View>
      <Body muted size={11.5} style={{ marginTop: 8, textAlign: 'center' }}>
        Example only — it disappears when the tour ends. Your real items will appear here.
      </Body>
    </View>
  );
}
