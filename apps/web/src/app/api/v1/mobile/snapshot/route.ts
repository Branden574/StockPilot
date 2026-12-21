import { NextResponse, type NextRequest } from 'next/server';
import { can, isManagerOrAbove } from '@stockpilot/core';

import { apiReadContext } from '@/server/lib/api-read-context';
import { PermissionsUnavailableError } from '@/lib/auth/effective-permissions';
import { countReadFilter, countReadScope } from '@/lib/auth/count-read-scope';
import { getWarehouseAccess, type WarehouseAccess } from '@/lib/auth/warehouse';
import { buildWarehouseScope } from '@/lib/warehouse-scope';
import { reportError } from '@/lib/error-reporter';
import { checkRateLimit } from '@/lib/rate-limit';
import { ServiceError, isModuleEnabled, type ServiceContext } from '@/server/services/context';
import { fetchAllRowsByIds, settleAsDataError } from '@/server/services/lib/fetch-by-ids';
import { PAGE_SIZE, fetchAllRows } from '@/server/services/lib/paginate';
import { postgrestErrorText } from '@/server/services/lib/postgrest-error';
import { ModulesUnavailableError, moduleSetUnreadable } from '@/lib/modules/module-state';
import { internalErrorResponse } from '@/server/lib/api-error-response';
import { signedOutAnswer } from '@/server/lib/api-signed-out';
import { withEveryCountLine } from './cc-lines';
import {
  ITEMS_PAGES_RATE_LIMIT,
  REMOVED_IDS_MAX,
  parseItemsPaging,
} from './items-paging';
import { newRereadBudget } from './line-reread';
import { withEveryPoLine } from './po-lines';

/**
 * Funnels every supabase error in this route through reportError() and
 * returns an opaque slug to the client. The previous shape leaked
 * Postgres error text (including table/column/RLS-policy names) into
 * the mobile app, which would surface in error reports + crashlytics.
 */
function dbError(
  ctx: { organizationId: string },
  tag: string,
  err: { message?: string; code?: string; details?: string; hint?: string },
) {
  // Log everything server-side via reportError. ALSO surface the tag
  // (which Supabase table the failure happened on) in the response
  // body so the mobile client can include it in its console warn —
  // saves a Vercel logs round-trip when diagnosing a fresh failure.
  // The message/code/hint go to the server log; only the tag leaks
  // to the client, which is intentional (no PII, just a table name).
  void reportError(new Error(err.message ?? 'unknown'), {
    tag: `mobile.snapshot.${tag}`,
    organizationId: ctx.organizationId,
    extra: {
      code: err.code ?? null,
      details: err.details ?? null,
      hint: err.hint ?? null,
    },
  });
  // The query's name and nothing more. The body used to carry the database's
  // own text as `detail` (table, column and policy names, S16); the phone
  // never read it, and the report above has it.
  return NextResponse.json({ error: 'internal_error', query: tag }, { status: 500 });
}

/**
 * A read's outcome held as a value, so a read that is still in flight (or has
 * already failed) can never become an unhandled rejection while the route
 * walks the results in order. `unwrap` re-throws a rejection at the exact
 * point the serial route would have thrown it.
 */
type Settled<T> = { ok: true; value: T } | { ok: false; reason: unknown };

function settle<T>(p: PromiseLike<T>): Promise<Settled<T>> {
  return Promise.resolve(p).then(
    (value): Settled<T> => ({ ok: true, value }),
    (reason: unknown): Settled<T> => ({ ok: false, reason }),
  );
}

function unwrap<T>(s: Settled<T>): T {
  if (!s.ok) throw s.reason;
  return s.value;
}

/**
 * What a warehouse-scoped read answers, without being sent, for a caller
 * narrowed to NO warehouse. Only `data` and `error` are ever read from a
 * result in this route.
 */
/** The most open purchase orders and in-progress counts one snapshot carries. */
const SNAPSHOT_OPEN_PO_LIMIT = 200;
const SNAPSHOT_OPEN_COUNT_LIMIT = 50;

const NO_ROWS = { data: [] as never[], error: null };

/**
 * A warehouse-scoped read: sent, or, when the caller is narrowed to no
 * warehouse, answered with NO_ROWS and never sent (a PostgREST builder sends
 * its request only when awaited, and this never awaits it).
 */
function scopedRead<T>(
  narrowedToNothing: boolean,
  read: PromiseLike<T>,
): Promise<Settled<T | typeof NO_ROWS>> {
  return settle<T | typeof NO_ROWS>(narrowedToNothing ? Promise.resolve(NO_ROWS) : read);
}

/**
 * The access this route builds its filters from for manager-and-above: every
 * warehouse, by role. The id list is never read when hasAllAccess is true.
 */
const ROLE_GRANTS_ALL: Pick<WarehouseAccess, 'hasAllAccess' | 'readableIds'> = {
  hasAllAccess: true,
  readableIds: [],
};

type ReadGateContext = Parameters<typeof can>[0] & Parameters<typeof isModuleEnabled>[0];

/**
 * Whether the caller may read open cycle counts: the read gate of
 * CycleCountsService.listPage (cycle-counts.ts), the same one the web count
 * list and count pages apply. The module is on, and the caller holds
 * cycle_counts:read or stock:adjust (someone who can count can see the
 * counts). There is no assignee exception in that gate: being assigned a
 * count decides which warehouses' counts a member sees, not whether they see
 * counts at all.
 */
function mayReadCycleCounts(ctx: ReadGateContext): boolean {
  return (
    isModuleEnabled(ctx, 'cycle_counts') &&
    (can(ctx, 'cycle_counts:read') || can(ctx, 'stock:adjust'))
  );
}

/**
 * Whether the caller may read kits: the module is on (BundlesService reads
 * assert it), and the caller holds a permission the web bundle pages open for
 * (dashboard/bundles/page.tsx: bundles:read or bundles:distribute;
 * dashboard/bundles/[id]/page.tsx also bundles:manage). The phone's Bundles
 * drawer entry asks for bundles:read or bundles:distribute (module registry).
 */
function mayReadKits(ctx: ReadGateContext): boolean {
  return (
    isModuleEnabled(ctx, 'bundles') &&
    (can(ctx, 'bundles:read') || can(ctx, 'bundles:distribute') || can(ctx, 'bundles:manage'))
  );
}

/**
 * Whether the caller may read purchase orders: the gate of
 * PurchaseOrdersService.get (purchase-orders.ts), which the web purchase
 * order pages also apply. The module is on, and the caller holds
 * purchase_orders:read. Costs on the lines go with the orders, as on the web.
 */
function mayReadPurchaseOrders(ctx: ReadGateContext): boolean {
  return isModuleEnabled(ctx, 'purchase_orders') && can(ctx, 'purchase_orders:read');
}

type ItemRow = {
  id: string;
  sku: string | null;
  name: string;
  barcode: string | null;
  quantity_on_hand: number;
  unit_cost: number | null;
  warehouse_id: string | null;
  item_type: string;
  is_bundle: boolean;
  updated_at: string;
};

/**
 * The items every items read of this route starts from, the whole-answer read
 * and the paged ones alike: the organization's active, non-deleted, non-kit
 * items. One place, so the two cannot drift apart.
 */
function itemsBase(ctx: ServiceContext) {
  return ctx.supabase
    .from('inventory_items')
    .select(
      `id, sku, name, barcode, quantity_on_hand, unit_cost, warehouse_id,
             item_type, is_bundle, updated_at`,
    )
    .eq('organization_id', ctx.organizationId)
    .is('deleted_at', null)
    .eq('status', 'active')
    .eq('is_bundle', false);
}

/** The caller's warehouses and the delta's cursor, applied to an items read. */
function itemsScope<Q extends ReturnType<typeof itemsBase>>(
  q: Q,
  scopeIds: string[] | null,
  since: string | null,
): Q {
  // in-list-bound: the caller's readable warehouses (an org's handful of sites)
  if (scopeIds) q = q.in('warehouse_id', scopeIds) as Q;
  if (since) q = q.gte('updated_at', since) as Q;
  return q;
}

/** An items read's failure as a value: returned or thrown, it is the items read's. */
const itemsFailed = (err: unknown) => ({
  rows: null,
  more: false,
  err: { message: err instanceof Error ? err.message : String(err) },
});

/**
 * One page of the caller's items, in id order, after `after` (the first page
 * when null): at most `limit` rows, and whether more remain. Asks for one row
 * past the page and sends none of it, so there is no count query, and an exact
 * multiple of the page size says "complete". Each read of up to PAGE_SIZE rows
 * starts after the last id held, never at an offset, so a row written or
 * archived between two reads moves nothing.
 */
async function readItemsPage(
  ctx: ServiceContext,
  scopeIds: string[] | null,
  since: string | null,
  after: string | null,
  limit: number,
): Promise<{ rows: ItemRow[]; more: boolean; err: null }> {
  const want = limit + 1;
  const got: ItemRow[] = [];
  let last = after;
  while (got.length < want) {
    const n = Math.min(PAGE_SIZE, want - got.length);
    let q = itemsScope(itemsBase(ctx).order('id', { ascending: true }).limit(n), scopeIds, since);
    if (last) q = q.gt('id', last);
    const res = await q;
    const { data, error } = res;
    if (error) throw new ServiceError('internal_error', postgrestErrorText(error, res));
    const page = (data ?? []) as unknown as ItemRow[];
    for (const r of page) got.push(r);
    if (page.length < n) break;
    last = (page[page.length - 1] as ItemRow).id;
  }
  return { rows: got.slice(0, limit), more: got.length > limit, err: null };
}

/** An item as the phone is sent it. */
const lastItemId = (read: { rows: ItemRow[] | null }) => read.rows?.[read.rows.length - 1]?.id ?? null;

const itemWire = (i: ItemRow) => ({
  id: i.id,
  sku: i.sku,
  name: i.name,
  barcode: i.barcode,
  quantityOnHand: Number(i.quantity_on_hand) || 0,
  unitCost: Number(i.unit_cost) || 0,
  warehouseId: i.warehouse_id,
  itemType: i.item_type,
});

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Top-level error wrapper. Every code path that previously could throw
 * (auth context resolution, warehouse access lookup, supabase query
 * builders) is now caught here so the mobile client never sees an
 * uncaught 500 without an accompanying server-side trace. The 60s
 * useSync foreground loop was triggering Vercel anomaly alerts because
 * exceptions thrown in `getWarehouseAccess()` propagated up with no
 * log, and Vercel categorized them as silent failures.
 */
async function handler(req: NextRequest): Promise<NextResponse> {
  try {
    return await snapshotGET(req);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    void reportError(err instanceof Error ? err : new Error(message), {
      tag: 'mobile.snapshot.uncaught',
    });
    // Mirror Next's own error logging so it shows up in `vercel logs`.
    console.error('[mobile.snapshot] uncaught:', message, stack);
    return NextResponse.json(
      { error: 'internal_error', code: 'snapshot_uncaught' },
      { status: 500 },
    );
  }
}

export const GET = handler;

/**
 * Bundle of everything the mobile app caches locally for offline use.
 *
 * Query: ?since=<iso>
 *   • Items, warehouses, POs, cycle counts, bundles changed since `since`.
 *   • If `since` is missing or invalid, returns a full snapshot.
 *
 * Optional paging of the items (items-paging.ts; no phone sends it yet):
 *   • ?itemsLimit=<n>: the whole answer, its items the first page in id order,
 *     and `itemsNextCursor` (the page's last id) when more remain.
 *   • ?itemsLimit=<n>&itemsAfter=<item id>: a later page: `serverTime`,
 *     `items` after that id and `itemsNextCursor`, nothing else. Same checks
 *     as page one, its own rate-limit bucket.
 *   • Without itemsLimit the answer is exactly what it was before.
 *
 * Scope:
 *   • Warehouses + items + POs are filtered to the user's warehouse access.
 *   • POs (with their lines and costs) go to a caller the web would show
 *     purchase orders to (mayReadPurchaseOrders); anyone else gets []. The
 *     phone never removes cached POs on a pull, and no phone screen reads
 *     them (its purchase order screens read live), so [] only stops
 *     refreshing what it held.
 *   • Cycle counts include all in_progress counts in scope, for a caller
 *     the web would show counts to (mayReadCycleCounts); anyone else gets [].
 *   • A scoped (staff/viewer) user with NO readable warehouse gets none of
 *     the four above: narrowed to nothing, never unfiltered.
 *   • Bundles: org-wide active bundles, for a caller the web would show kits
 *     to (mayReadKits); anyone else gets [] and activeBundleIds []. Mobile
 *     only reads them for distribution; cross-warehouse phantom math happens
 *     server-side.
 *   • An empty list keeps the response's shape. The phone reads an empty
 *     openCycleCounts as "no open counts" and clears its clean cached counts
 *     on any pull, and an empty activeBundleIds as "no active kits" and
 *     clears its cached kits on any pull (apps/mobile/src/lib/sync.ts).
 *
 * Response shape:
 *   {
 *     serverTime: iso,                         // mobile sets next `since` to this
 *     warehouseScope: { hasAllAccess, warehouseNames },  // scoped-view banner
 *     warehouses: [{ id, name }],
 *     items: [{ id, sku, name, barcode, qty, unit_cost, warehouse_id, item_type }],
 *     openPOs: [{ id, po_number, status, expected_at, warehouse_id, lines: [...] }],
 *     openCycleCounts: [{ id, status, warehouse_id, started_at, lines: [...] }],
 *     bundles: [{ id, name, sku, components: [{ item_id, qty, optional }],
 *                 phantom_qty, preassembly_enabled }],
 *     removedItemIds?: string[],   // delta pulls only — items that LEFT scope
 *     activeBundleIds?: string[]   // the COMPLETE active-bundle id set
 *   }
 *
 * Removals (SP-081b): `items` and `bundles` are `since`-filtered, so a delta
 * response is a list of ADDITIONS/CHANGES and has no way to say "this row is
 * gone". Archived/soft-deleted items and deactivated bundles therefore lived
 * on in the handset's SQLite until the next FULL resync (org switch or
 * sign-out) — staff kept opening a kit from the cached Bundles list and
 * enqueueing a distribute the server then refused. The two fields above give
 * a delta pull the vocabulary to remove. Both are ADDITIVE and OPTIONAL: a
 * binary that predates them ignores unknown JSON keys and behaves exactly as
 * before, and an absent field means "the server told us nothing to remove"
 * (never "remove everything").
 */
async function snapshotGET(req: NextRequest) {
  const read = await apiReadContext(req);
  if ('response' in read) return read.response;
  const ctx = read.ctx;
  if (!ctx) {
    return signedOutAnswer(req, { error: 'unauthenticated' });
  }
  // A context without an effective permission set is refused before anything
  // else, as /api/v1/me/permissions refuses it and as withApiContext refuses
  // a set it could not read: the handler above answers 500 and reports it.
  // The phone saves this route's `permissions` list as the member's own set
  // and gates its screens on it, so an empty list here would close screens
  // the member may use; on a non-2xx it keeps its saved set and pulls again
  // later. The read gates below would otherwise fall back to the role's
  // defaults (can()). A known empty set is still answered, with [].
  if (!ctx.permissions) throw new PermissionsUnavailableError();
  // The organization's module state could not be read (docket S81). This
  // route lists the whole set and gates three lists on it, so it refuses
  // here, before the rate-limit slot and every read: the route's 500 with its
  // own tag, reported as a warning. The phone keeps its cache (counts and
  // kits included) and pulls again. Past this line the set is a plain one, so
  // no later read of it can throw.
  if (moduleSetUnreadable(ctx.enabledModules)) {
    return internalErrorResponse(new ModulesUnavailableError(), 'mobile.snapshot.module_state', {
      organizationId: ctx.organizationId,
    });
  }

  // The paging parameters (items-paging.ts). A request that carries neither is
  // answered as it always was. A bad one is refused here, after sign-in and
  // before any read or rate-limit slot, and the answer does not repeat it.
  const paging = parseItemsPaging(new URL(req.url).searchParams);
  if (paging.kind === 'invalid') {
    return NextResponse.json({ error: 'bad_request', code: 'invalid_items_paging' }, { status: 400 });
  }
  // A later page (itemsAfter) is its own, much lighter read, so it has its own
  // bucket, keyed the same way; page one and every request without the
  // parameters keep the snapshot's own.
  const laterPage = paging.kind === 'page' && paging.after !== null;

  // Manager-and-above see every warehouse because of their ROLE, and the
  // lookup is not made for them. getWarehouseAccess answers hasAllAccess =
  // true for them on the same isManagerOrAbove(role) test whatever its
  // `warehouses` list read returns (lib/auth/warehouse.ts), and this route
  // never reads a manager's id list: every warehouse filter below is skipped
  // for an all-access caller, and warehouseScope names come from this
  // route's own warehouses read. Asking anyway cost a manager one more read
  // per sync (on a Bearer ctx it is a direct `warehouses` query) and a way to
  // fail: a failed list read turned into a 500 for a caller whose access
  // never depended on it.
  //
  // Staff and viewer (the 0280 all-warehouses flag included) are decided by
  // their own assignment rows, so for them the lookup runs, through
  // ctx.supabase (the Bearer-bound client: the cookie client is anon on a
  // cookie-less request and would see zero assignment rows).
  //
  // Sent BEFORE the rate-limit verdict and read AFTER it, so the two round
  // trips overlap instead of queueing: measured 2026-09-22, a call through
  // our servers can stall 1-8 s at Supabase's entry point, and this route
  // used to pay for its ~11 calls one after another. This is the only read a
  // refused request can cause, and it is the cheap one (the caller's own
  // assignment rows); none of it reaches the response of a refused request.
  // Held as a settled value so a failure is handled, and reported, only when
  // the request is actually served, exactly as before.
  const accessP = isManagerOrAbove(ctx.role)
    ? null
    : settle((async () => getWarehouseAccess(ctx))());

  // Per-user throttle: this is the mobile app's full/delta sync. 30/min easily
  // covers pull-to-refresh + foreground delta syncs while capping a tight loop
  // (the heaviest authenticated query path). Fail-open.
  //
  // It cannot start any earlier than this. Its key is the VERIFIED user id,
  // which exists only once withApiContext has validated the token; keying it
  // on an unverified token's `sub` would let anyone holding a forged token
  // spend a real user's budget and stop that user's phone from syncing. And
  // no data read below starts until this says yes: the heavy reads are what
  // the limit exists to cap.
  const rl = laterPage
    ? await checkRateLimit(`mobile-snapshot-pages:user:${ctx.userId}`, ITEMS_PAGES_RATE_LIMIT, 60_000)
    : await checkRateLimit(`mobile-snapshot:user:${ctx.userId}`, 30, 60_000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return NextResponse.json(
      { error: 'rate_limited', message: 'Syncing too often — try again shortly.' },
      { status: 429, headers: { 'retry-after': String(retryAfter) } },
    );
  }

  const url = new URL(req.url);
  const sinceRaw = url.searchParams.get('since');
  const since =
    sinceRaw && !Number.isNaN(Date.parse(sinceRaw))
      ? new Date(sinceRaw).toISOString()
      : null;

  // For staff and viewer, an access lookup that threw, or that answered from
  // a failed read, is a REFUSAL: no data read is built, and the phone keeps
  // what it has.
  //
  // This used to fall back to hasAllAccess: true ("RLS still gates"). That
  // dropped every warehouse filter below for a staff or viewer caller, so the
  // response was bounded by row level security alone, and it told the phone
  // "every warehouse" in warehouseScope. An authorization input that could
  // not be read must deny, never widen.
  //
  // Why a 500 and not an empty "no warehouses" 200: a 200 is an instruction
  // the phone acts on. On a full pull sync.ts sweeps every cached item the
  // response did not carry (STALE_ITEMS_SWEEP_SQL), so an empty answer to a
  // transient read failure would wipe a staffer's offline inventory, and the
  // banner would tell them they have no warehouses. Every other failed read in
  // this route already answers 500 `internal_error` with a `query` tag, and
  // pullSnapshot treats any non-2xx as "keep the cache, retry on the next
  // tick". Same contract, same report tag as before.
  let access: Pick<WarehouseAccess, 'hasAllAccess' | 'readableIds'> = ROLE_GRANTS_ALL;
  if (accessP) {
    const accessResult = await accessP;
    if (!accessResult.ok || accessResult.value.unreadable) {
      const err = accessResult.ok ? new Error('warehouse access unreadable') : accessResult.reason;
      void reportError(err instanceof Error ? err : new Error(String(err)), {
        tag: 'mobile.snapshot.warehouse_access',
        organizationId: ctx.organizationId,
      });
      return NextResponse.json(
        { error: 'internal_error', query: 'warehouse_access' },
        { status: 500 },
      );
    }
    access = accessResult.value;
  }

  // The warehouses every warehouse-scoped read below is narrowed to: null for
  // an all-access caller (no narrowing), otherwise exactly the readable ids.
  // Narrowing is decided by whether this is null, NEVER by its length. The
  // filters used to be guarded by `!hasAllAccess && readableIds.length`, so a
  // scoped member whose lookup succeeded but found no assignment got no
  // filter at all: every warehouse, item, PO and count that row level
  // security let through, and a phone that cached them. A scoped caller with
  // no readable warehouse is narrowed to nothing, and gets nothing.
  const scopeIds: string[] | null = access.hasAllAccess ? null : access.readableIds;
  // Narrowed to nothing: the four warehouse-scoped reads answer NO_ROWS and
  // are never sent (scopedRead). Not sent as `.in(col, [])` either: nothing
  // about the answer should rest on how PostgREST reads an empty list, and it
  // saves four round trips. The org-wide reads (bundles for a caller who may
  // read kits, and the two removal reads) run as usual, so a delta pull still
  // reports every item that changed since its cursor as removed.
  const seesNoWarehouse = scopeIds !== null && scopeIds.length === 0;
  // The three reads the web gates on a module and a permission, decided from
  // the caller's own effective permissions and enabled modules (ctx). A
  // caller who may not read one gets an empty list in the same shape, and
  // its read is never sent.
  const skipPos = seesNoWarehouse || !mayReadPurchaseOrders(ctx);
  // Which open counts the caller reads: the one count read rule
  // (lib/auth/count-read-scope.ts), the rule the web count list and count
  // page apply. Every count for an all-access caller; for anyone else the
  // counts of their readable warehouses, and a count with no warehouse only
  // when it is assigned to them; none for a member with no readable
  // warehouse, whose read is not sent.
  const countScope = countReadScope(access, ctx.userId);
  const skipCounts = countScope.kind === 'none' || !mayReadCycleCounts(ctx);
  const sendsKits = mayReadKits(ctx);
  // The snapshot's items follow the View items permission. A member who holds
  // neither items:read nor a kit permission (the kit screen names its
  // components from the cached items) gets the same answer with an empty items
  // list, and the item reads are not sent. Never a refusal: one 403 would
  // also withhold the modules, permissions and cursor in the same answer.
  const sendsItems = can(ctx, 'items:read') || sendsKits;
  // Taken before any read below is sent, so the next delta's cursor can only
  // overlap this pull, never leave a gap after it.
  const serverTime = new Date().toISOString();

  // A later page: the same sign-in, workspace, module, permission, warehouse
  // and rate-limit decisions as above have all been made; what is left is its
  // items, and nothing else is read or sent.
  if (paging.kind === 'page' && paging.after !== null) {
    if (seesNoWarehouse || !sendsItems) return NextResponse.json({ serverTime, items: [] });
    const page = await readItemsPage(ctx, scopeIds, since, paging.after, paging.limit).catch(
      itemsFailed,
    );
    if (page.err) return dbError(ctx, 'items', page.err);
    const rows = page.rows ?? [];
    return NextResponse.json({
      serverTime,
      items: rows.map(itemWire),
      ...(page.more ? { itemsNextCursor: (rows[rows.length - 1] as ItemRow).id } : {}),
    });
  }

  // ── Every read goes out at once ─────────────────────────────────
  // Measured 2026-09-22: these ran one after another, so a stall at
  // Supabase's entry point on ANY of them was added to the phone's wait
  // (bundles alone took 3779 ms inside one user's snapshot at 18:45:23Z).
  // None of them depends on another, except the bundle components and
  // phantoms, which need the bundle ids and so chain behind the bundles read
  // without holding up anything else. The snapshot now costs its slowest
  // read instead of the sum of all of them.
  //
  // Every read is still built on ctx.supabase (the caller's own client, under
  // their row level security) with exactly the filters it had. The RESULTS
  // are checked in the old order further down, so a failure answers with the
  // same response and the same single report it always did: the first read,
  // in that order, that came back with an error or threw.

  // ── Warehouses ──────────────────────────────────────────────────
  let whQ = ctx.supabase
    .from('warehouses')
    .select('id, name, updated_at')
    .eq('organization_id', ctx.organizationId)
    .order('name', { ascending: true });
  // Restrict to the caller's readable warehouses. The PostgREST builder is
  // immutable — `.in()` returns a NEW builder, so the result must be
  // reassigned or the warehouse-access filter is silently dropped (a
  // restricted user would otherwise receive the org's full warehouse list).
  // in-list-bound: the caller's readable warehouses (an org's handful of sites)
  if (scopeIds) whQ = whQ.in('id', scopeIds);
  const warehousesP = scopedRead(seesNoWarehouse, whQ);

  // ── Items ───────────────────────────────────────────────────────
  // `is_bundle` is NOT NULL DEFAULT false on every row (see migration
  // 0040), so the previous `.or('is_bundle.is.null,is_bundle.eq.false')`
  // was over-defensive AND occasionally tripped PostgREST's null-
  // comparison parser when the bundles migration hadn't refreshed the
  // schema cache. Simpler eq filter — same result, no edge cases.
  //
  // PostgREST silently caps any single query at 1000 rows (max_rows).
  // A `.limit(2000)` call was therefore silently truncating large
  // inventories. Use fetchAllRows to page through all matching rows.
  // Stable order on `id` guarantees pages don't overlap or skip rows
  // when records are written between page fetches.
  //
  // A request that asks for pages (itemsLimit) reads the first page of them
  // instead, by the same filters (itemsBase, itemsScope).
  const itemsP = seesNoWarehouse || !sendsItems
    ? Promise.resolve({ rows: [] as ItemRow[], more: false, err: null })
    : paging.kind === 'page'
      ? readItemsPage(ctx, scopeIds, since, null, paging.limit).catch(itemsFailed)
      : fetchAllRows<ItemRow>((from, to) => {
        let q = itemsBase(ctx).order('id', { ascending: true }).range(from, to);
        q = itemsScope(q, scopeIds, since);
        return q;
      }).then(
        (rows) => ({ rows, more: false, err: null }),
        // Any failure, returned or thrown, is reported as the items read: the
        // same catch-all this read has always had.
        itemsFailed,
      );

  // ── Open POs (and their lines) ──────────────────────────────────
  // purchase_orders ships through a destination_location_id pointer
  // (FK to locations); each location carries the warehouse_id. The
  // canonical PO service uses an embedded join — same here. Use !inner
  // only when filtering, otherwise we'd drop POs whose destination is
  // null.
  const destEmbed = scopeIds
    ? 'destination:locations!destination_location_id!inner (warehouse_id)'
    : 'destination:locations!destination_location_id (warehouse_id)';
  let poQ = ctx.supabase
    .from('purchase_orders')
    .select(
      `id, po_number, status, expected_at, destination_location_id, updated_at,
       ${destEmbed},
       items:purchase_order_items (
         id, item_id, quantity_ordered, quantity_received, unit_cost
       )`,
    )
    .eq('organization_id', ctx.organizationId)
    .in('status', ['ordered', 'partially_received', 'draft'])
    .order('updated_at', { ascending: false })
    // One more than the 200 sent, to know whether the list is cut (openPOsCut).
    .limit(SNAPSHOT_OPEN_PO_LIMIT + 1);
  // in-list-bound: the caller's readable warehouses (an org's handful of sites)
  if (scopeIds) poQ = poQ.in('destination.warehouse_id', scopeIds);
  if (since) poQ = poQ.gte('updated_at', since);
  const posP = scopedRead(skipPos, poQ);

  // ── Open cycle counts (and their lines) ─────────────────────────
  const selectCounts = () =>
    ctx.supabase.from('cycle_counts').select(
      `id, count_number, status, warehouse_id, started_at, assigned_to, notes,
       lines:cycle_count_lines (
         id, item_id, expected_quantity, counted_quantity
       )`,
    );
  const countsQuery = (withNumber: boolean) => {
    let ccQ = withNumber
      ? selectCounts()
      : // Before 0358 (see below): the same read without the column. Its rows
        // simply lack count_number, which the serializer treats as optional.
        (ctx.supabase.from('cycle_counts').select(
          `id, status, warehouse_id, started_at, assigned_to, notes,
       lines:cycle_count_lines (
         id, item_id, expected_quantity, counted_quantity
       )`,
        ) as unknown as ReturnType<typeof selectCounts>);
    ccQ = ccQ
      .eq('organization_id', ctx.organizationId)
      .eq('status', 'in_progress')
      .order('started_at', { ascending: false })
      // One more than the 50 sent, to know whether the list is cut
      // (openCycleCountsCut).
      .limit(SNAPSHOT_OPEN_COUNT_LIMIT + 1);
    // The count read rule as a filter (countScope): the caller's readable
    // warehouses, and a count with no header warehouse only when it is
    // assigned to them. Built only for a caller whose read is sent
    // (readCounts below), never for scope `none`.
    const countFilter = countReadFilter(countScope);
    if (countFilter) ccQ = ccQ.or(countFilter);
    return ccQ;
  };
  // A member with no readable warehouse gets no counts at all, the
  // null-warehouse ones included: the web's CycleCountsService.listPage()
  // lists none for them, and the phone should not list more than it. A caller
  // outside mayReadCycleCounts gets no counts either. For both the query is
  // not even built.
  const readCounts = (withNumber: boolean) =>
    skipCounts
      ? scopedRead(true, Promise.resolve(NO_ROWS))
      : scopedRead(false, countsQuery(withNumber));

  // DEPLOY-ORDER SAFETY: count_number arrives with migration 0358. Against a
  // database that has not run it, the column read fails with 42703
  // (undefined_column), and failing this read fails the WHOLE snapshot, i.e.
  // every phone's offline sync. So that one error, and only that one, reads
  // the counts again without the column: they sync without their references
  // ("Reference unavailable" on the phone) until the migration lands.
  const countsP = readCounts(true).then((settled) =>
    settled.ok && (settled.value as { error?: { code?: string } | null }).error?.code === '42703'
      ? readCounts(false)
      : settled,
  );

  // ── Bundles ─────────────────────────────────────────────────────
  // Embedded joins to two relations (bundle_components AND the phantom
  // inventory_items pointer) can trip PostgREST's schema cache when
  // it's stale — and on a fresh deploy the cache is sometimes a few
  // seconds behind the migration. Split into three queries instead:
  // bundles → components by bundle_id → phantom rows by id. Stitched
  // together in code. Single round-trip via parallel awaits, and the
  // shape sent to the client is unchanged.
  let bQ = ctx.supabase
    .from('bundles')
    .select(`id, name, sku, preassembly_enabled, phantom_item_id, updated_at`)
    .eq('organization_id', ctx.organizationId)
    .eq('is_active', true)
    .is('archived_at', null)
    .order('name', { ascending: true });
  if (since) bQ = bQ.gte('updated_at', since);
  const bundlesP = settle(
    (async () => {
      // A caller outside mayReadKits: no kits, and with no bundle ids the two
      // follow-ups below send nothing either (fetchAllRowsByIds of []).
      const bundlesRes = sendsKits ? await bQ : NO_ROWS;
      // A failed bundles read never sends the two follow-ups, as before.
      if (bundlesRes.error) return { ok: false as const, error: bundlesRes.error };

      const bundleIds = (bundlesRes.data ?? []).map((b) => b.id as string);
      const phantomIds = (bundlesRes.data ?? [])
        .map((b) => b.phantom_item_id as string | null)
        .filter((v): v is string => Boolean(v));

      // An org's active bundles are not capped. One `.in()` of every bundle
      // id failed past ~215 locally and ~395 in production, which failed the
      // whole snapshot (the phone's sync) for an org with that many bundles;
      // and a bundle's components were one unpaged read, cut at 1000 rows.
      // Both now go 100 ids per request, paged, into the same { data, error }
      // shape, so a failure still answers as bundle_components /
      // bundle_phantoms below.
      type ComponentRow = {
        bundle_id: string;
        item_id: string;
        quantity: number;
        is_optional: boolean;
      };
      type PhantomRow = { id: string; quantity_on_hand: number; warehouse_id: string | null };
      const [componentsRes, phantomsRes] = await Promise.all([
        settleAsDataError(
          fetchAllRowsByIds<ComponentRow>(bundleIds, (batch) => (from, to) =>
            ctx.supabase
              .from('bundle_components')
              .select('bundle_id, item_id, quantity, is_optional')
              .in('bundle_id', batch)
              // (bundle_id, item_id) is the primary key: a stable page order.
              .order('bundle_id', { ascending: true })
              .order('item_id', { ascending: true })
              .range(from, to),
          ),
        ),
        settleAsDataError(
          fetchAllRowsByIds<PhantomRow>(phantomIds, (batch) => (from, to) =>
            ctx.supabase
              .from('inventory_items')
              .select('id, quantity_on_hand, warehouse_id')
              .in('id', batch)
              // A deleted kit item's kits cannot be handed out: distribute
              // (0365) reads it as 0 and assemble refuses it. Left out here,
              // the bundle ships phantomQty 0, so its stock never reaches the
              // phone's cache.
              .is('deleted_at', null)
              .order('id', { ascending: true })
              .range(from, to),
          ),
        ),
      ]);
      return { ok: true as const, bundles: bundlesRes.data, componentsRes, phantomsRes };
    })(),
  );

  // ── Removal reads: sent now, read after the payload ─────────────
  // What they are for, and why each is shaped the way it is, is noted where
  // their results are read below.
  //
  // (a) Every non-bundle item id that changed since the cursor. Delta pulls
  // only. Sending it alongside the items read, instead of after every other
  // read, also narrows the window in which a row edited between the two
  // reads is reported as removed (it heals on the next pull either way).
  //
  // A request that asks for pages (itemsLimit) sends this read once its first
  // page is in, and asks only for the ids up to the page's last one (a later
  // page has not been delivered yet, so what it holds is not "removed"), and
  // for at most REMOVED_IDS_MAX of them, so the list cannot grow with the
  // organization. The ids it could not cover are told as `removedCut` below.
  const changedItemsP = since && sendsItems
    ? settle(
        (async () => {
          // Paged: the page's last id when more pages follow, else no bound.
          const firstPage = paging.kind === 'page' ? await itemsP : null;
          const upTo = firstPage?.more ? lastItemId(firstPage) : null;
          return fetchAllRows<{ id: string }>(
            (from, to) => {
              let cq = ctx.supabase
                .from('inventory_items')
                .select('id')
                .eq('organization_id', ctx.organizationId)
                // is_bundle rows are a different species (a bundle's phantom
                // stock row), excluded from `items` structurally rather than by
                // lifecycle — they were never delivered, so reporting them as
                // "removed" would be pure payload noise on every sync tick.
                .eq('is_bundle', false)
                .gte('updated_at', since)
                .order('id', { ascending: true })
                .range(from, to);
              if (upTo) cq = cq.lte('id', upTo);
              return cq;
            },
            paging.kind === 'page' ? { cap: REMOVED_IDS_MAX + 1 } : {},
          );
        })(),
      )
    : null;
  // (b) The org's COMPLETE active-bundle id set, independent of `since`.
  // Paged through fetchAllRows because a single .select() is silently
  // clamped to PostgREST's max_rows (1000) and a truncated list would wipe
  // live bundles.
  // A caller outside mayReadKits gets the complete set it may read: none. Sent
  // as [] rather than left out, so a delta pull also clears kits the phone
  // cached before (an absent list changes nothing on the phone).
  const activeBundleRowsP = settle(
    !sendsKits
      ? Promise.resolve([] as Array<{ id: string }>)
      : fetchAllRows<{ id: string }>((from, to) =>
          ctx.supabase
            .from('bundles')
            .select('id')
            .eq('organization_id', ctx.organizationId)
            .eq('is_active', true)
            .is('archived_at', null)
            .order('id', { ascending: true })
            .range(from, to),
        ),
  );

  // ── Results, in the serial route's order ────────────────────────
  const { data: warehouses, error: whErr } = unwrap(await warehousesP);
  if (whErr) return dbError(ctx, 'warehouses', whErr);

  const { rows: items, more: itemsMore, err: itemFetchErr } = await itemsP;
  if (itemFetchErr) return dbError(ctx, 'items', itemFetchErr);

  const { data: posRead, error: poErr } = unwrap(await posP);
  if (poErr) return dbError(ctx, 'pos', poErr);
  // The cut flag counts ORDERS (one past the limit was asked for), never lines,
  // so it is computed before any order's lines are re-read.
  const openPOsCut = (posRead ?? []).length > SNAPSHOT_OPEN_PO_LIMIT;
  const posSent = (posRead ?? []).slice(0, SNAPSHOT_OPEN_PO_LIMIT);
  // An order of 1,000 lines or more may have come back cut: read it in full.
  // The lines read again are limited for the whole answer (line-reread.ts):
  // the orders are sent first, then the counts, and the budget is spent in
  // that order.
  const rereadBudget = newRereadBudget();
  const poLines = await withEveryPoLine(
    ctx,
    posSent as unknown as Array<{ id: string; items?: unknown }>,
    rereadBudget,
  );
  if (poLines.error) return dbError(ctx, 'po_lines', poLines.error);
  const pos = poLines.pos as unknown as typeof posSent;

  const { data: countsRead, error: ccErr } = unwrap(await countsP);
  if (ccErr) return dbError(ctx, 'cycle_counts', ccErr);
  const openCycleCountsCut = (countsRead ?? []).length > SNAPSHOT_OPEN_COUNT_LIMIT;
  const countsSent = (countsRead ?? []).slice(0, SNAPSHOT_OPEN_COUNT_LIMIT);
  // A count of 1,000 lines or more may have come back cut: read it in full.
  const countLines = await withEveryCountLine(
    ctx,
    countsSent as unknown as Array<{ id: string; lines?: unknown }>,
    rereadBudget,
  );
  if (countLines.error) return dbError(ctx, 'cycle_count_lines', countLines.error);
  const counts = countLines.counts as unknown as typeof countsSent;

  const bundleReads = unwrap(await bundlesP);
  if (!bundleReads.ok) return dbError(ctx, 'bundles', bundleReads.error);
  const { bundles, componentsRes, phantomsRes } = bundleReads;
  if (componentsRes.error) return dbError(ctx, 'bundle_components', componentsRes.error);
  if (phantomsRes.error) return dbError(ctx, 'bundle_phantoms', phantomsRes.error);

  const componentsByBundle = new Map<
    string,
    Array<{ item_id: string; quantity: number; is_optional: boolean }>
  >();
  for (const c of (componentsRes.data ?? []) as Array<{
    bundle_id: string;
    item_id: string;
    quantity: number;
    is_optional: boolean;
  }>) {
    const list = componentsByBundle.get(c.bundle_id) ?? [];
    list.push({ item_id: c.item_id, quantity: c.quantity, is_optional: c.is_optional });
    componentsByBundle.set(c.bundle_id, list);
  }
  const phantomById = new Map<
    string,
    { quantity_on_hand: number; warehouse_id: string | null }
  >();
  for (const p of (phantomsRes.data ?? []) as Array<{
    id: string;
    quantity_on_hand: number;
    warehouse_id: string | null;
  }>) {
    phantomById.set(p.id, { quantity_on_hand: p.quantity_on_hand, warehouse_id: p.warehouse_id });
  }

  // ── Removals ────────────────────────────────────────────────────
  // See the "Removals (SP-081b)" note on the doc block above for WHY.
  //
  // Both reads FAIL CLOSED by omitting their field: the client treats an
  // absent list as "no instruction" (today's behaviour), whereas a short or
  // empty list built from a failed read would delete rows the phone should
  // still hold. Their failures are reported here and only here, so a pull
  // that already failed above still reports once, as it always did.
  //
  // (a) Items that left scope since the cursor. Delta pulls ONLY: without
  // `since` this would enumerate every item the org ever archived, and a
  // full pull is already reconciled client-side by sweeping the rows it
  // did not receive.
  //
  // Deliberately NOT expressed as the inverse predicate in PostgREST
  // (`.neq('status','active')` drops NULL status, `.not('deleted_at',
  // 'is',null)` is another NULL trap — recurring bug pattern #23). Instead
  // ask for the ids of EVERY non-bundle row that changed since the cursor
  // and subtract the ones the payload above actually delivered: whatever
  // the in-scope query filters on, changed-but-not-delivered means "no
  // longer in scope", and the two sets can never drift apart.
  //
  // Residual gap, on purpose: a row that left the caller's RLS visibility
  // entirely (moved to an unreadable warehouse, or into a hidden category)
  // is invisible to this read too, so it is not reported. Closing that
  // needs a service-role read; the full-pull sweep still catches it.
  let removedItemIds: string[] | undefined;
  let removedCut = false;
  if (changedItemsP) {
    const changed = await changedItemsP;
    if (changed.ok) {
      const delivered = new Set((items ?? []).map((i) => i.id));
      removedItemIds = changed.value
        .slice(0, paging.kind === 'page' ? REMOVED_IDS_MAX : undefined)
        .map((r) => r.id)
        .filter((id) => !delivered.has(id));
      // Only a request that asked for pages can be cut: with more pages to
      // come, or a list past the cap, not every removal is listed.
      removedCut = paging.kind === 'page' && (itemsMore || changed.value.length > REMOVED_IDS_MAX);
    } else {
      const err = changed.reason;
      void reportError(err instanceof Error ? err : new Error(String(err)), {
        tag: 'mobile.snapshot.removed_items',
        organizationId: ctx.organizationId,
      });
    }
  }
  // (b) The client treats this set as authoritative and deletes any cached
  // bundle absent from it, so it MUST be complete — hence the paging above.
  let activeBundleIds: string[] | undefined;
  const activeBundleRows = await activeBundleRowsP;
  if (activeBundleRows.ok) {
    activeBundleIds = activeBundleRows.value.map((r) => r.id);
  } else {
    const err = activeBundleRows.reason;
    void reportError(err instanceof Error ? err : new Error(String(err)), {
      tag: 'mobile.snapshot.active_bundle_ids',
      organizationId: ctx.organizationId,
    });
  }
  return NextResponse.json({
    serverTime,
    since,
    // Capability, learned from the server and never guessed (F11-4): this web
    // build accepts an operationId on POST /api/v1/items/[id]/adjust and answers
    // a repeat of it without moving the stock again. Additive: no shipped phone
    // reads it as anything but a missing field (apps/mobile api() casts the
    // answer; there is no schema), and a phone that has not learned it sends no
    // id. Set by code that has the route; the database half (migration 0630) is
    // guarded by the route itself, which refuses a keyed request before any write
    // when the function is missing.
    acceptsAdjustOperationIds: true,
    // The org's enabled module ids. Mobile derives its drawer + gates its
    // bottom tabs from this set (mirrors the web sidebar, which already
    // derives from the registry). string[] over the wire; mobile re-hydrates
    // it into a Set<ModuleId>.
    enabledModules: Array.from(ctx.enabledModules),
    // The caller's EFFECTIVE permissions (role defaults + org overrides, mig
    // 0207). Mobile gates its drawer nav on this so a revoked permission hides
    // its link — mirrors the web sidebar's ctx.permissions gating. string[]
    // over the wire; mobile re-hydrates into a Set<Permission>. Always the
    // set that was read: a context without one was refused above.
    permissions: Array.from(ctx.permissions),
    // Warehouse scoping for the caller — drives the mobile Items screen's
    // scoped-view banner (web parity with ScopedWarehouseNotice). Reuses the
    // access decision computed above; the pure builder also narrows the
    // warehouse rows to the caller's readable set, so a scoped user with no
    // assignments reports [] (and the banner says so) on either account.
    warehouseScope: buildWarehouseScope(
      access,
      (warehouses ?? []).map((w) => ({ id: w.id as string, name: w.name as string })),
    ),
    warehouses: (warehouses ?? []).map((w) => ({
      id: w.id,
      name: w.name,
    })),
    items: (items ?? []).map(itemWire),
    openPOs: (pos ?? []).map((p) => {
      const lines = ((p as { items?: unknown[] }).items ?? []) as Array<{
        id: string;
        item_id: string;
        quantity_ordered: number;
        quantity_received: number;
        unit_cost: number;
      }>;
      const dest = (p as { destination?: { warehouse_id?: string | null } | { warehouse_id?: string | null }[] | null }).destination;
      const destWarehouseId = Array.isArray(dest)
        ? (dest[0]?.warehouse_id ?? null)
        : (dest?.warehouse_id ?? null);
      const cut = (p as { linesCut?: true; lineCount?: number });
      return {
        id: p.id,
        // Only an order whose lines were not read in full carries these: its
        // first 1,000 lines are all the phone is sent, and lineCount is how
        // many it has.
        ...(cut.linesCut ? { linesCut: true, lineCount: cut.lineCount } : {}),
        poNumber: p.po_number,
        status: p.status,
        expectedAt: p.expected_at,
        warehouseId: destWarehouseId,
        lines: lines.map((l) => ({
          id: l.id,
          itemId: l.item_id,
          qtyOrdered: Number(l.quantity_ordered) || 0,
          qtyReceived: Number(l.quantity_received) || 0,
          unitCost: Number(l.unit_cost) || 0,
        })),
      };
    }),
    // True when more open purchase orders (200 sent) or in-progress counts
    // (50 sent) match the caller's reads than the lists above carry. On a
    // delta pull the purchase orders are the ones changed since the cursor.
    openPOsCut,
    openCycleCountsCut,
    openCycleCounts: (counts ?? []).map((c) => {
      const lines = ((c as { lines?: unknown[] }).lines ?? []) as Array<{
        id: string;
        item_id: string;
        expected_quantity: number;
        counted_quantity: number | null;
      }>;
      const cut = (c as { linesCut?: true; lineCount?: number });
      return {
        id: c.id,
        // As an order's: set only when the lines were not read in full.
        ...(cut.linesCut ? { linesCut: true, lineCount: cut.lineCount } : {}),
        // The count's permanent reference (0358). The phone stores it beside
        // the header and renders it with formatCycleCountNumber.
        countNumber: (c as { count_number?: number | null }).count_number ?? null,
        status: c.status,
        warehouseId: c.warehouse_id,
        startedAt: c.started_at,
        assignedTo: c.assigned_to,
        notes: c.notes,
        lines: lines.map((l) => ({
          id: l.id,
          itemId: l.item_id,
          expected: Number(l.expected_quantity) || 0,
          counted:
            l.counted_quantity == null ? null : Number(l.counted_quantity),
        })),
      };
    }),
    bundles: (bundles ?? []).map((b) => {
      const phantom = b.phantom_item_id ? phantomById.get(b.phantom_item_id as string) : null;
      const components = componentsByBundle.get(b.id as string) ?? [];
      return {
        id: b.id,
        name: b.name,
        sku: b.sku,
        preassemblyEnabled: Boolean(b.preassembly_enabled),
        phantomItemId: b.phantom_item_id,
        phantomQty: phantom ? Number(phantom.quantity_on_hand) || 0 : 0,
        phantomWarehouseId: phantom?.warehouse_id ?? null,
        components: components.map((c) => ({
          itemId: c.item_id,
          quantity: Number(c.quantity) || 0,
          isOptional: Boolean(c.is_optional),
        })),
      };
    }),
    // Spread-conditional so a failed removal read OMITS the key rather than
    // sending `null`/`[]` — the client's `Array.isArray()` guard must see
    // "absent", which is its no-op path. An EMPTY array is still sent when
    // the read succeeded and there is genuinely nothing active/removed:
    // that is a real instruction, not a failure.
    ...(removedItemIds ? { removedItemIds } : {}),
    ...(activeBundleIds ? { activeBundleIds } : {}),
    // Only a request that asked for pages (itemsLimit) can carry these two.
    // itemsNextCursor: the last item id of this page, present only when more
    // items remain; no cursor means the items are complete. removedCut: the
    // removal list is not complete (see the removal read above).
    ...(itemsMore ? { itemsNextCursor: lastItemId({ rows: items }) } : {}),
    ...(removedCut ? { removedCut: true } : {}),
  });
}
