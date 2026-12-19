// apps/web/src/app/api/items/search/route.ts
import { NextResponse } from 'next/server';

const ITEM_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

import { apiReadContext } from '@/server/lib/api-read-context';
import { isbnVariants } from '@/lib/books/isbn-variants';
import { IN_FILTER_MAX_VALUES } from '@/lib/supabase/in-filter';
import { answerModuleState } from '@/server/lib/api-error-response';
import type { ServiceContext } from '@/server/services/context';
import { InventoryService, type ItemListSort } from '@/server/services/inventory';
import { ItemImagesService } from '@/server/services/item-images';
import { displayGroupFields, readDisplayGroupsByItemIds } from '@/server/services/lib/display-groups';
import { signedOutAnswer } from '@/server/lib/api-signed-out';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_TYPES = new Set([
  'product',
  'book',
  'asset',
  'consumable',
  'all',
]);
const VALID_STATUSES = new Set([
  'active',
  'archived',
  'discontinued',
  'all',
]);
const VALID_SORTS = new Set<ItemListSort>([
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

/**
 * Dedicated search endpoint used by the InventoryTable's instant-search
 * client flow. A thin wrapper around InventoryService.list that also
 * batches primary-image signed URLs so the response is drop-in
 * compatible with what the table renders today.
 *
 * Separate from /api/search (the command-palette endpoint) because that
 * one searches across items + POs + suppliers + warehouses and caps at
 * 5 per group. This one is items-only and supports the full filter set
 * the inventory page exposes.
 *
 * Also the shared search behind the cycle-count picker (`?browse=1`), the
 * order add-items picker (repeated `?type=`) and the PO line-item picker
 * (`?slim=1&isbn=1&expected=any`, plus `?ids=` for label resolution), the
 * bundle component picker (`?rank=relevance`, best match first), and the
 * Rentals items list's search box (`?rentalsOnly=1&type=all`). Every flag
 * added for one of those is opt-in: with none of them present the request
 * behaves exactly as it always has.
 */
export async function GET(req: Request): Promise<Response> {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthorized' });
  }
  try {
    return await searchItems(req, ctx);
  } catch (e) {
    // A module state that could not be read (docket S81) is the fixed
    // try-again answer; anything else is thrown on, as before.
    return answerModuleState(e, 'items.search.module_state');
  }
}

/** The search itself, for the caller withApiContext resolved. */
async function searchItems(req: Request, ctx: ServiceContext): Promise<Response> {
  const url = new URL(req.url);
  const params = url.searchParams;
  const raw = (params.get('q') ?? '').trim();
  // Browse mode (`?browse=1`): the cycle-count embedded picker needs a
  // paginated default listing BEFORE the user types anything, so it can
  // render a checkable list on open. Only that flag relaxes the 2-char
  // floor — the instant-search flow keeps its guard so a keystroke of
  // "a" never triggers an unfiltered org-wide scan.
  const browse = params.get('browse') === '1';

  // `includeRentals=1`: the item cost history picker lists every item the
  // member reads, rentals too. The Items listing never includes a rental
  // (list() always says is_rental = false) and `rentalsOnly` returns rentals
  // alone, so this asks for both listings, as the same member, and merges
  // them (see below). The one accepted value is '1'; anything else is refused
  // before anything is read, and so is a combination the merge does not
  // serve: it exists for the plain name-ordered first window of a search and
  // for nothing else. Opt-in: without it nothing changes.
  const includeRentalsValues = params.getAll('includeRentals');
  const includeRentals = includeRentalsValues.length > 0;
  if (includeRentals) {
    const refusal = includeRentalsRefusal(params, includeRentalsValues);
    if (refusal) {
      return NextResponse.json({ error: 'invalid_parameter', message: refusal }, { status: 400 });
    }
  }

  // Resolve-by-id mode (`?ids=<uuid>&ids=<uuid>`). A picker that pages its
  // results server-side still has to render the LABEL of an already-selected
  // row that no longer appears in the current page — an edit-mode PO line
  // pointing at an off-page item would otherwise render blank. This reads
  // those exact ids through InventoryService.lineLabelsByIds (org, RLS,
  // warehouse and viewer-grant scoped like list(), so it can't widen
  // visibility) and, like a label lookup must, ignores `q` entirely.
  // UUID-validated before it reaches PostgREST: `ids` is the one param that
  // flows into a raw `.in('id', ...)` list, and the repo's own precedent
  // (PoImportsService.UUID_RE, po-imports.ts:370, guarding the lineage
  // lookup) is to shape-check an id rather than hand an arbitrary string to
  // the filter builder. A malformed value is dropped, not passed through -
  // a label lookup has no reason to accept one.
  const ids = params
    .getAll('ids')
    .filter((v) => ITEM_ID_RE.test(v))
    // InventoryService.list() refuses more ids than one `.in()` batch holds;
    // the PO form chunks its requests by the same constant.
    .slice(0, IN_FILTER_MAX_VALUES);
  const byIds = ids.length > 0;

  if (!browse && !byIds && raw.length < 2) {
    return NextResponse.json({ items: [], total: 0 });
  }

  // A single `type=` keeps the legacy one-value contract (including 'all').
  // REPEATING it (`type=product&type=asset&type=consumable`) narrows to that
  // SET instead — the order add-items picker needs its "Inventory" tab to span
  // every non-book type the order-creation catalog allows, and splitting the
  // types client-side would make `total` describe a different set than the one
  // being rendered, so Load more would lie.
  const rawTypes = params.getAll('type').filter((t) => VALID_TYPES.has(t));
  const narrowedTypes = rawTypes.filter((t) => t !== 'all') as Array<
    'product' | 'book' | 'asset' | 'consumable'
  >;
  const itemTypes = narrowedTypes.length > 1 ? narrowedTypes : undefined;
  const rawType = rawTypes[0];
  const itemType =
    itemTypes === undefined && rawType
      ? (rawType as 'product' | 'book' | 'asset' | 'consumable' | 'all')
      : undefined;

  // Rentals only (`?rentalsOnly=1`), for the Rentals items list's search box:
  // the search lists the same set that page lists (InventoryService.list's
  // `rentalsOnly`, a query filter on `is_rental = true`), scoped exactly like
  // every other search here (org, RLS, warehouses, viewer grants), so it shows
  // nothing the page does not. Without the flag the listing keeps
  // `is_rental = false`, so a rental never reaches the Items or Books tables or
  // a picker. With it and no `type`, every type is searched: a rental can be a
  // product or a book (the shared rentalItemsPredicate), and the listing's
  // default type, 'product', would hide a book. It applies to the search
  // listing below only (not to `ids` label lookups or the ranked picker
  // search). Opt-in: without it nothing changes.
  const rentalsOnly = params.get('rentalsOnly') === '1';

  // `bundles=exclude` drops kit/bundle SKUs, matching what the order-creation
  // catalog (loadCatalogItems) does. Opt-in: the inventory table still shows
  // bundles, which is the whole point of the flag existing there.
  const excludeBundles = params.get('bundles') === 'exclude';

  // `orderable=1` keeps only records shown in Orders (order_catalog_visible,
  // migration 0413), matching the order-creation catalog: the order Add items
  // picker sends it, so a record hidden from new ordering is not offered (the
  // server refuses it anyway). Opt-in: Items, Books, counts, the PO form, the
  // bundle picker and rentals keep listing hidden records.
  const orderCatalogVisibleOnly = params.get('orderable') === '1';

  const rawStatus = params.get('status');
  const status =
    rawStatus && VALID_STATUSES.has(rawStatus)
      ? (rawStatus as 'active' | 'archived' | 'discontinued' | 'all')
      : undefined;

  const stock = params.get('stock');
  const lowStock = stock === 'low';
  const outOfStock = stock === 'out';

  // Expected-items visibility (mig 0277): mirrors the list pages —
  // '?expected=1' returns ONLY items awaiting their first receipt (the
  // Expected chip view's in-view search); '?expected=any' applies NO
  // predicate, which is what the PO item pickers need (re-ordering a SKU
  // that is on order but never received must reuse the existing row rather
  // than invite a duplicate — same rule the PO pages' server-side
  // list({ expected: 'any' }) already follows); anything else excludes
  // them, which InventoryService.list does by default.
  const rawExpected = params.get('expected');
  const expected: boolean | 'any' =
    rawExpected === 'any' ? 'any' : rawExpected === '1';

  // ISBN-10 ⇄ ISBN-13 equivalence (`?isbn=1`). A book is stocked under
  // whichever ISBN form was captured at creation (barcode = ISBN, the same
  // column po-imports-lines.ts matches an imported book line against), so a
  // buyer typing the other form finds nothing without expanding it. Opt-in,
  // and isbnVariants() returns [] for anything that isn't a 10/13-character
  // ISBN, so a normal word query is unaffected either way.
  const wantIsbn = params.get('isbn') === '1';
  const isbnMatches = wantIsbn && raw ? isbnVariants(raw) : [];

  const rawSort = params.get('sort');
  const sort =
    rawSort && VALID_SORTS.has(rawSort as ItemListSort)
      ? (rawSort as ItemListSort)
      : undefined;

  const categoryIds = params.getAll('cat').filter(Boolean);
  const locationIds = params.getAll('loc').filter(Boolean);
  const rack = params.get('rack') ?? undefined;

  // Optional warehouse narrowing (`?wh=<id>`), used by the cycle-count
  // picker's warehouse filter. InventoryService.list treats this as a
  // manager/admin-only convenience filter — warehouse-scoped users are
  // force-narrowed to their assignments regardless of what's passed.
  const warehouseId = params.get('wh') || undefined;

  // Clamp ranges so a hostile caller can't request 1M-row pages or
  // skip to offset 10^9. InventoryService.list also clamps but we
  // catch obvious garbage at the boundary.
  const limit = Math.min(200, Math.max(1, Number(params.get('limit')) || 50));
  const offset = Math.min(10_000, Math.max(0, Number(params.get('offset')) || 0));

  const inventorySvc = new InventoryService(ctx);

  if (byIds) {
    // Label resolution, not search: no q, no chip filters, and nothing
    // filtered out for what became of the item. A line can point at an item
    // that was archived, is still awaiting its first receipt, is a rental,
    // is a kit's pre-assembled stock, or was DELETED after it was put on the
    // PO; rendering that line blank is the bug this mode exists to stop. The
    // PO save refuses a deleted item's or a kit's line by name, so the form
    // must be able to show which line that is: each row says what it is
    // (`deleted`, `is_rental`, `is_bundle`). Always the slim text shape.
    const rows = await inventorySvc.lineLabelsByIds(ids, { itemType, itemTypes, warehouseId });
    const items = rows.map((r) => ({
      id: r.id,
      sku: r.sku,
      name: r.name,
      barcode: r.barcode ?? null,
      item_type: r.item_type,
      unit_cost: Number(r.unit_cost) || 0,
      group_id: r.group_id ?? null,
      variant_size: r.variant_size ?? null,
      deleted: r.deleted_at != null,
      is_rental: r.is_rental === true,
      is_bundle: r.is_bundle === true,
    }));
    return NextResponse.json({ items, total: items.length });
  }

  // Relevance mode (`?rank=relevance`), for a search-as-you-type picker that
  // wants the item the person meant at the top: an exact SKU or barcode
  // first, then name/SKU prefix, a word in the name, anything containing the
  // search, and rows that only have every word somewhere; name order within
  // each. InventoryService.searchForPicker reads the matches and ranks them in
  // one level of requests, with no holdings, value sum or images.
  //
  // It honours q, type, bundles, status, expected, isbn, wh and limit (default
  // 20, at most 200), and nothing else: no paging (`offset`), no sort, no
  // chip filters. Rows are the picker shape: id, sku, name, barcode,
  // item_type, quantity_on_hand, awaiting_first_receipt, warehouse_name and
  // match. `total` counts every match, so a picker can say how many it is not
  // showing. Opt-in: without the flag nothing below changes.
  if (params.get('rank') === 'relevance' && raw.length >= 2) {
    const rankLimit = Math.min(200, Math.max(1, Number(params.get('limit')) || 20));
    const ranked = await inventorySvc.searchForPicker({
      q: raw,
      itemType,
      itemTypes,
      excludeBundles,
      ...(orderCatalogVisibleOnly ? { orderCatalogVisibleOnly: true } : {}),
      status: expected === true ? 'all' : status,
      expected,
      ...(isbnMatches.length > 0 ? { isbnVariants: isbnMatches } : {}),
      warehouseId,
      limit: rankLimit,
    });
    return NextResponse.json({ items: ranked.items, total: ranked.total });
  }

  // `includeRentals=1` (see its validation above): both listings, as the same
  // member through the same service, merged by name; always the slim text
  // shape. The two sets can not overlap, so the total is their sum and the
  // first `limit` rows by name are the first `limit` of the two windows,
  // merged. Refused above unless the request is a name-ordered first window.
  if (includeRentals) {
    const merged = await listWithRentals(
      inventorySvc,
      {
        q: raw,
        itemType,
        itemTypes,
        excludeBundles,
        status: expected === true ? 'all' : status,
        lowStock,
        outOfStock,
        expected,
        ...(isbnMatches.length > 0 ? { isbnVariants: isbnMatches } : {}),
        sort,
        categoryIds,
        locationIds,
        rack,
        warehouseId,
        limit,
        offset,
      },
      limit,
    );
    return NextResponse.json({ items: slimRows(merged.items), total: merged.total });
  }

  // THE LIST TABLES' OWN REQUEST (`?groups=1`). Only the Items, Books and
  // Rentals items tables send it; no picker does. Those tables draw each hit
  // as one of their own rows, so a hit also carries what the list page's rows
  // carry: its display group (0400) and its PLACEMENT FACTS, read with the
  // helpers the pages use (list()'s own figures with the stock in warehouses a
  // staff member or viewer cannot see, and the holding lines from
  // placementBreakdown, one read for every hit). Without them the Rack cell
  // fell back to the stored rack label, so a record in a crate on a rack read
  // "-" as a hit. Without the flag the request is exactly as before.
  const listTable = params.get('groups') === '1';

  const result = await inventorySvc.list({
    q: raw,
    itemType: rentalsOnly && itemType === undefined && itemTypes === undefined ? 'all' : itemType,
    itemTypes,
    excludeBundles,
    ...(orderCatalogVisibleOnly ? { orderCatalogVisibleOnly: true } : {}),
    // The Expected view spans lifecycles (mobile's listStatusPredicate
    // lifecycle:null; the Items/Books pages pass status:'all' the same
    // way) — so searching inside the chip view also reaches a flagged
    // item someone manually archived. `expected: 'any'` is NOT that
    // view: it must keep the caller's own status filter (default
    // active-only), or a PO picker would start offering archived rows.
    status: expected === true ? 'all' : status,
    lowStock,
    outOfStock,
    expected,
    ...(isbnMatches.length > 0 ? { isbnVariants: isbnMatches } : {}),
    ...(rentalsOnly ? { rentalsOnly: true } : {}),
    sort,
    categoryIds,
    locationIds,
    rack,
    warehouseId,
    limit,
    offset,
    ...(listTable ? { withElsewhere: true } : {}),
  });

  // Slim projection (`?slim=1`), for pickers that render a text row and no
  // thumbnail — the PO item picker fires one request per debounced keystroke
  // and has no use for a description, a custom_fields blob, or a batch of
  // signed storage URLs it will never render. Skipping the image batch drops
  // a whole storage round trip per keystroke. Opt-in: without the flag the
  // response is exactly the shape every existing caller reads today.
  if (params.get('slim') === '1') {
    const slim = slimRows(result.items);
    return NextResponse.json({ items: slim, total: result.total });
  }

  // Attach signed image URLs in batch. Mirrors what page.tsx does for
  // the SSR render so the client-side swap is visually consistent.
  const imagesSvc = new ItemImagesService(ctx);
  const hitIds = result.items.map((i) => i.id as string);
  // Group selected (0400): each hit's display group, through the caller's own
  // client (RLS: a membership only when its record is readable), so a search
  // hit on one member keeps its group context ("In group <name>"). In parallel
  // with the images; never fails the search. Opt-in (`?groups=1`, recheck
  // R2-6): only the Items and Books tables show groups, so the order Add items
  // picker and the count picker, which use this same listing, neither pay for
  // the read nor receive the fields.
  // The holding lines are one batched read for all the hits (through the
  // caller's own service, so its client and RLS), failing closed to no lines.
  const [imagesById, displayGroups, placementLines] = await Promise.all([
    imagesSvc.primaryImagesForItems(hitIds),
    listTable
      ? readDisplayGroupsByItemIds(ctx.supabase, ctx.organizationId, hitIds)
      : Promise.resolve(null),
    listTable ? inventorySvc.placementBreakdown(hitIds) : Promise.resolve(null),
  ]);

  const items = result.items.map((i) => {
    const cf = (i as { custom_fields?: Record<string, unknown> | null })
      .custom_fields;
    const cfThumb =
      cf && typeof cf === 'object' && typeof cf.thumbnail_url === 'string'
        ? (cf.thumbnail_url as string)
        : null;
    return {
      id: i.id as string,
      sku: i.sku as string,
      barcode: (i as { barcode?: string | null }).barcode ?? null,
      name: i.name as string,
      quantity_on_hand: Number(i.quantity_on_hand) || 0,
      reorder_point: Number(i.reorder_point) || 0,
      unit_cost: Number(i.unit_cost) || 0,
      retail_price: Number(i.retail_price) || 0,
      status: i.status as 'active' | 'archived' | 'discontinued',
      // Expected pill (mig 0277) on server-search rows — only ever true
      // inside the ?expected=1 view (the default list excludes flagged).
      awaiting_first_receipt: i.awaiting_first_receipt === true,
      category_id: (i as { category_id?: string | null }).category_id ?? null,
      primary_location_id:
        (i as { primary_location_id?: string | null }).primary_location_id ??
        null,
      warehouse_id: (i as { warehouse_id?: string | null }).warehouse_id ?? null,
      item_type: i.item_type as 'product' | 'book' | 'asset' | 'consumable',
      custom_fields: cf ?? null,
      // WHERE THE STOCK IS (item_stock_levels, carrying locations.kind), which
      // InventoryService.list already fetched for its own placement math. The
      // cycle-count picker renders a walk-to label off this row and had no way
      // to tell a crate from a rack without it — so it printed the rack an
      // item's custom_fields still name after a position-less put-away, and
      // disagreed with the very count sheet the picker produces.
      placed_holdings: (i as { placed_holdings?: unknown }).placed_holdings ?? [],
      updated_at: i.updated_at as string,
      image_url:
        imagesById.get(i.id as string) ?? cfThumb ?? null,
      ...(displayGroups ? displayGroupFields(displayGroups.get(i.id as string)) : {}),
      // The list tables' placement facts (see `listTable`).
      ...(placementLines
        ? {
            staged_quantity: i.staged_quantity,
            unplaced_quantity: i.unplaced_quantity,
            placed_quantity: i.placed_quantity,
            placed_racks: i.placed_racks,
            rackHoldingsCount: i.rackHoldingsCount,
            elsewhere_quantity: i.elsewhere_quantity,
            placement_lines: placementLines.get(i.id as string) ?? [],
          }
        : {}),
    };
  });

  // When the read of the stock in other warehouses failed, list() says so and
  // the figures above cover the caller's own warehouses only (0371): hand the
  // flag on so the table can say it, as the list pages do.
  return NextResponse.json({
    items,
    total: result.total,
    ...(listTable ? { elsewhereUnavailable: result.elsewhereUnavailable === true } : {}),
  });
}

/**
 * Why `includeRentals` can not be used with this request, or null when it can.
 * One value, '1'; and only on the plain name-ordered first window of a search.
 */
function includeRentalsRefusal(params: URLSearchParams, values: string[]): string | null {
  if (values.length !== 1 || values[0] !== '1') {
    return 'includeRentals takes the value 1.';
  }
  if (params.get('rentalsOnly') !== null) return 'includeRentals can not be combined with rentalsOnly.';
  if (params.get('rank') !== null) return 'includeRentals can not be combined with rank.';
  if (params.getAll('ids').length > 0) return 'includeRentals can not be combined with ids.';
  if (params.get('groups') !== null) return 'includeRentals can not be combined with groups.';
  if (params.get('sort') !== 'name_asc') return 'includeRentals needs sort=name_asc.';
  const offset = params.get('offset');
  if (offset !== null && Number(offset) !== 0) return 'includeRentals needs offset 0.';
  return null;
}

type ListFilters = Parameters<InventoryService['list']>[0];

/** The listing with rentals out, the listing of rentals only, merged by name. */
async function listWithRentals(
  svc: InventoryService,
  filters: NonNullable<ListFilters>,
  limit: number,
) {
  const [plain, rentals] = await Promise.all([
    svc.list(filters),
    svc.list({ ...filters, rentalsOnly: true }),
  ]);
  const byName = (a: { name?: unknown; id?: unknown }, b: { name?: unknown; id?: unknown }) =>
    String(a.name ?? '').localeCompare(String(b.name ?? '')) ||
    String(a.id ?? '').localeCompare(String(b.id ?? ''));
  const items = [...plain.items, ...rentals.items].sort(byName).slice(0, limit);
  return { ...plain, items, total: plain.total + rentals.total };
}

/** The `?slim=1` text row of a listing. */
function slimRows(rows: Array<Record<string, unknown>>) {
  return rows.map((i) => ({
    id: i.id as string,
    sku: i.sku as string,
    name: i.name as string,
    // Books store their ISBN here (barcode = ISBN), which is what the
    // picker row shows next to the Book marker.
    barcode: (i as { barcode?: string | null }).barcode ?? null,
    item_type: i.item_type as 'product' | 'book' | 'asset' | 'consumable',
    unit_cost: Number(i.unit_cost) || 0,
    // Sports variant identity (0298) — NULL on every item in every
    // non-sports org. Carried so a picked variant keeps its identity.
    group_id: (i as { group_id?: string | null }).group_id ?? null,
    variant_size: (i as { variant_size?: string | null }).variant_size ?? null,
  }));
}
