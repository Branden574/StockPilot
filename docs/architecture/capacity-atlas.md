# Capacity and architecture atlas

Where each scale-sensitive path lives, the rule that keeps it correct, and the
limits written in the code. Read it with [`docs/SYSTEM-GUIDE.md`](../SYSTEM-GUIDE.md)
(the whole system) and [`load-tests/README.md`](../../load-tests/README.md)
(how the paths are measured).

Conventions. In paths, `web/` means `apps/web/src/` and `mobile/` means
`apps/mobile/`. Every constant named here is exported from the file beside it.
A limit that is not a constant or a rule in the code is not stated as fact.
Numbers from a measured run appear only in topic 8.

Sections: 1 inventory paths, 2 permissions and caches, 3 pagination and exports, 4 idempotency, 5 realtime, 6 media, 7 background jobs, 8 capacity.

---

## 1. Inventory request and stock-transaction paths

**What it is.** Reading the Items and Books lists, and changing stock. A stock
change is one database function call that moves the holding and writes the
movement in one transaction.

**Read path (web list page).**

1. `web/app/(dashboard)/dashboard/inventory/page.tsx` (Books:
   `web/app/(dashboard)/dashboard/books/page.tsx`) builds the context and filters.
2. Up to `INSTANT_MODE_MAX_ROWS` rows the page uses `loadInventoryList` and
   `loadInventoryDataset` (`web/server/loaders/inventory-list.ts`): a stored
   first page and the full row set, for managers and above only
   (`canUseSharedInventoryCaches`). Everyone else reads live.
3. Above it the page calls `readKeysetPageRows`
   (`web/server/services/lib/keyset-page.ts`), then
   `InventoryService.listKeysetPage` (`web/server/services/inventory.ts`), then
   the database function `public.inventory_list_page`
   (`supabase/migrations/0631_inventory_list_page_keeps_groups_whole.sql`) on
   the caller's own client. It returns ids, unit keys, the row total and the next
   cursor; full rows are then read by id in that order.
4. "Load more" posts to `web/app/api/inventory/list-page/route.ts`, driven by
   `web/components/inventory/use-paged-read.tsx`.
5. The phone calls the same function: `readPagedPage` in
   `mobile/src/lib/inventory-paged-read.ts`.

**Write path (quick adjust).**

1. `POST /api/v1/items/[id]/adjust` (`web/app/api/v1/items/[id]/adjust/route.ts`):
   `apiContextGate` (`web/server/lib/api-context-gate.ts`), rate limit, body check.
2. `InventoryService.adjustStock` and `adjustStockByHand`
   (`web/server/services/inventory.ts`): permission, archived state, warehouse write access.
3. The RPC `public.adjust_stock`; with an operation id, `public.adjust_stock_once`
   (`supabase/migrations/0630_stock_operations_quick_adjust_once.sql`), which runs
   `adjust_stock` unchanged and records the id in the same transaction (topic 4).
4. After the commit: audit row, webhook, expiry of the list cache tag
   (`revalidateInventoryList`, `web/server/services/lib/inventory-list-cache.ts`).
5. Other writers use the same ledger functions: `public.transfer_stock` and
   `adjust_stock` (`supabase/migrations/0327_stock_rpc_integrity_and_nonneg_level_quantity.sql`),
   and the remove-stock route (`web/app/api/v1/items/[id]/remove-stock/`).

**Rule.** The quantity on record equals the sum of its movements: the holding
and the movement commit together or not at all. The list function is
`SECURITY INVOKER` with an empty `search_path`; row-level security decides what
the caller sees, and the organization argument is only a filter.

**Limits.**

| Constant | File | Value |
|---|---|---|
| `INSTANT_MODE_MAX_ROWS` | `web/lib/inventory/instant-mode.ts` | 2,000 |
| `KEYSET_UNIT_CEILING` | `web/lib/inventory/keyset-read.ts` | 10,000 |
| `KEYSET_PAGE_UNITS`, `KEYSET_PAGE_ROWS` | `web/lib/inventory/keyset-read.ts` | 30 units, 300 rows |
| `PAGED_PAGE_UNITS`, `PAGED_PAGE_ROWS` | `mobile/src/lib/inventory-paged-read.ts` | 50 units, 300 rows |
| `LIST_TTL_SEC` | `web/server/loaders/inventory-list.ts` | 60 s |

**Read before changing.** The header of migration 0631 (unit rule, modes,
cursor contract); `web/lib/inventory/keyset-read.ts`; the "OPERATION IDS" and
header blocks of the adjust route; `packages/core/src/inventory/display-units.ts`
and `packages/core/src/inventory/unit-key-corpus.ts` (the unit rule exists in
TypeScript and SQL; one corpus is asserted by both).

---

## 2. Permission boundaries and cache scope

**What it is.** Every request resolves who is asking, in which organization,
with which permissions and warehouses. Code scopes first; row-level security in
the database is the last line and refuses anyway.

**Path.**

1. Pages: `withContext` (`web/server/services/context.ts`), request-cached.
   Routes: `withApiContext` (`web/lib/auth/api-context.ts`); read routes use
   `apiReadContext` (`web/server/lib/api-read-context.ts`); writes add `apiContextGate`.
2. `ServiceContext` carries `organizationId`, `userId`, `role`, effective
   `permissions`, `enabledModules`, the authenticator state and a client bound
   to the caller's session.
3. Services call `assertPermission`, `assertModuleEnabled` and
   `assertWarehouseAccess` (`web/lib/auth/warehouse.ts`; `getWarehouseAccess`
   returns `readableIds`, `writableIds`, `hasAllAccess`).
4. Reads and writes run on the caller's client, so policies apply. The admin
   (service-role) client is used by scheduled jobs, the broadcast sender and
   named server-only readers, not for a member's own reads and writes.

**Rules.**

- Owner, admin and manager see every warehouse of the active organization;
  staff and viewers see their assigned ones (`roleSeesEveryWarehouse`).
- A shared cache holds only what every caller allowed to read it would see.
  `canUseSharedInventoryCaches` admits managers and above holding `items:read`.
- Cache keys carry the scope. Items/Books entries: (organization, warehouse
  key, view), tagged `inventoryListTag(organizationId)`
  (`web/server/services/lib/inventory-list-cache.ts`). Order catalog: (organization,
  warehouse, scope key); `FULL_CATALOG_SCOPE_KEY` (`'ALL'`) is the one variant
  shared by callers who see every row (`web/server/loaders/orders-new-catalog.ts`).
- A write expires its own organization's tag only.
- `web/lib/dashboard/request-cache.ts` and `web/lib/dashboard/cached-org.ts`
  deliberately avoid the shared data cache.
- `supabase/migrations/0639_policies_evaluate_the_caller_once.sql` restates 76
  policies so `auth.uid()` is a scalar sub-select: the caller is looked up once
  per statement, not once per row. It changes cost, not who may read or write.

**Limits.** None in rows. `CACHE_ENTRY_LIMIT_BYTES` (2 MB,
`web/server/services/lib/cache-entry-size.ts`) bounds any cached entry.

**Read before changing.** `docs/security/SECURITY-INVARIANTS.md`;
`docs/security/data-classification.md`; the header of
`web/server/services/context.ts`; the header of migration 0639 (fingerprints,
lock footprint); `web/server/loaders/orders-new-catalog.cached.guard.test.ts`.
A policy change is an access change and is reviewed as one.

---

## 3. Pagination, grouping and export consistency

**What it is.** No list or file silently drops rows: it holds everything, or it
says how many it holds of how many.

**The two list regimes.**

| Regime | Size | How |
|---|---|---|
| Whole | web up to `INSTANT_MODE_MAX_ROWS` (2,000); phone up to `POSTGREST_MAX_ROWS` (1,000, `mobile/src/lib/inventory-paging.ts`, equal to `max_rows` in `supabase/config.toml`) | stored first page and full set (web); one read (phone) |
| Paged | above those | `inventory_list_page`; "Load more" with "Showing N of M" (`showingText`, `web/lib/inventory/keyset-read.ts`; `pagedShowingLine`, `mobile/src/lib/inventory-paged-read.ts`) |

In the paged regime the function has two modes. Up to `KEYSET_UNIT_CEILING`
(10,000 filtered rows) it is in `units` mode: display groups and same-SKU
families stay whole. Above it, `plain` mode: rows in sort order, groups drawn
only from the rows loaded, and the page says so (`KEYSET_PLAIN_NOTE`). Nothing
is cut in either mode. A `units` cursor is refused (`22023`, hint
`start_again`) once the filtered set passes the bound in the migration
(`v_bound`, 15,000); the client shows `KEYSET_START_AGAIN_TEXT`. The list is
not a snapshot: a row edited between two pages can move across the cursor, and
the client drops a row it already shows (`appendDroppingSeen`). The paged read
offers five sorts; a web view past 2,000 rows in another sort keeps the older
fixed slices.

**Exports.** `web/lib/exports/export-limits.ts` is the one place the routes and
the dialog both read.

| Constant | Value | Meaning |
|---|---|---|
| `EXPORT_CSV_ROW_LIMIT` | 100,000 | CSV rows; the file ends with a line saying where it stopped |
| `EXPORT_SORTED_ROW_LIMIT` | 10,000 | up to here the file follows list order; past it, id order |
| `EXPORT_FILE_ROW_LIMIT` | 1,000 | Excel and PDF rows (built whole in memory) |
| `EXPORT_PAGE_SIZE` | 1,000 | rows per read of a streamed export |
| `EXPORT_DEADLINE_MS` | 240,000 | a streamed export stops and says so |

Routes: `web/app/api/inventory/export/route.tsx`,
`web/app/api/inventory/export.csv/route.ts`. Movements CSV:
`MOVEMENTS_EXPORT_ROW_CAP` (10,000, `web/lib/movements-export-limit.ts`), last
line `# truncated: exported N of M rows` (`web/app/api/movements/export.csv/route.ts`).

**Report ceilings and `readCut`.** A report that reads a bounded number of rows
returns `readCut` (`{ counted, total }`) in its result
(`web/server/services/reports.ts`). The page, the CSV's last line and the PDF
footer print the same sentence from `web/lib/reports/read-cut-copy.ts`
(`bundleShortagesCutCopy`, `supplierScorecardCutCopy`, `itemCostHistoryCutCopy`).
A report never shows a short total without it.

| Constant | File | Value |
|---|---|---|
| `BUNDLE_SHORTAGE_EVENT_CEILING` | `web/server/services/reports.ts` | 50,000 |
| `SUPPLIER_SCORECARD_PO_CEILING` | `web/server/services/reports.ts` | 50,000 |
| `ITEM_COST_HISTORY_LINE_CEILING` | `web/server/services/reports.ts` | 10,000 per source |
| `TREND_ROW_CEILING` | `web/server/loaders/inventory-trend-read.ts` | 50,000; past it the read fails rather than show a partial trend |
| `REPORT_PDF_MAX_ROWS` | `web/lib/pdf/report-row-limit.ts` | 4,000; a larger file is refused with a sentence pointing to the CSV |
| `REPORT_ROWS_PER_PAGE` | `web/lib/reports/row-pages.ts` | 100 |
| `BOOK_REPORT_PDF_MAX_ROWS`, `BOOK_REPORT_CSV_MAX_ROWS` | `packages/core/src/reports/book-order-totals.ts` | 900, 20,000 |
| `LOOKUP_ROW_CEILING` | `web/server/services/lib/lookup-ceiling.ts` | 10,000 |
| `CATALOG_ROW_CEILING` | `web/server/loaders/orders-new-catalog.ts` | 10,000; reaching it is reported |

Memory, not time, sets `REPORT_PDF_MAX_ROWS`; the reasoning is in the header of
`web/lib/pdf/report-row-limit.ts`.

**Read before changing.** Migration 0631 header; `web/lib/inventory/keyset-read.ts`;
`web/lib/exports/export-limits.ts` with `web/app/api/export-routes.limit-order.test.ts`;
`web/lib/reports/read-cut-copy.ts` with `web/lib/reports/read-cut-copy.ceilings.test.ts`.
A new bounded read returns a `readCut`-style count and a sentence, in the page
and in every download.

---

## 4. Idempotency and offline retry

**What it is.** A quick stock adjustment that carries an operation id is applied
once, however many times it is sent. A retry after a lost answer is therefore safe.

**Path.**

1. The phone queues an adjustment with its own `idempotency_key`
   (`mobile/src/lib/queue.ts`); `markSending` stores the id with the hand-off.
2. `drainQueue` (`mobile/src/lib/sync.ts`) plans each send with `planAdjustSend`
   (`mobile/src/lib/adjust-operation.ts`). An id is sent only after the snapshot
   answer says the server accepts ids (`acceptsAdjustOperationIds`,
   `web/app/api/v1/mobile/snapshot/route.ts`).
3. `POST /api/v1/items/[id]/adjust` takes `operationId` (uuid, with a reason
   code). It reads the caller's own record first (`checkStockOperationReplay`,
   `web/server/services/stock-operations.ts`), then runs the usual gates, then
   `adjust_stock_once`.
4. Answers: first run 200, id echoed. Repeat: 200 `replayed: true` with the
   time, no quantity, and none of the after-write work. Same id, different
   request: 409 `idempotency_conflict`. Lock busy: 503 `busy` with `Retry-After`.
   Function missing: 503, nothing written, never the unkeyed call.
5. After a lost answer the phone asks
   `GET /api/v1/stock-operations/quick-adjust/[operationId]`
   (`web/app/api/v1/stock-operations/quick-adjust/[operationId]/route.ts`),
   which answers `none` or `applied`; it sends again with the same id only on `none`.

**Rules.**

- The record is keyed by (organization, member, operation type, id) and holds a
  request hash, the item and the time, written in the same transaction as the
  movement. A refused or failed adjustment leaves no record.
- The id is looked up under an advisory lock on (organization, caller, type,
  id). Lock order: operation, item row, holdings.
- The status read is membership-only and gives the same words for an id never
  used and an id that belongs to someone else.
- Only the queued (offline) adjustment is keyed; other writes keep their own retry rules.

**Limits.**

| Constant or rule | File | Value |
|---|---|---|
| record retention | `supabase/migrations/0630_stock_operations_quick_adjust_once.sql` (`_stock_operation_floors`) | 400 days |
| `OPERATION_RECORD_MAX_AGE_MS` | `mobile/src/lib/adjust-operation.ts` | 365 days; an older queued row is parked, not sent |
| `ADJUST_LOST_ANSWER_CAP` | `mobile/src/lib/adjust-operation.ts` | 12 lost answers in a row, then parked |
| status read rate limit | status route | 60 a minute per user |
| `DEFAULT_TIMEOUT_MS` | `mobile/src/lib/api.ts` | 20 s phone wait (the route's `maxDuration` is 30 s) |
| `UNCONFIRMED_SETTLE_MS` | `mobile/src/lib/unconfirmed-stock.ts` | 90 s |

Old records are removed by `purge_stock_operations()` (service role only),
called by `runStockOperationRetention`
(`web/server/services/stock-operation-retention.ts`) from the daily
`purge-ai-chat-history` job, and only when `STOCK_OPERATION_RETENTION_FLAG` is
exactly `on`.

**Read before changing.** Header of migration 0630 (steps, lock order, revert);
the "OPERATION IDS" block in the adjust route; the header of
`mobile/src/lib/adjust-operation.ts`; `web/server/services/stock-operations.ts`.
Never add a fallback from the keyed call to the unkeyed one.

---

## 5. Realtime topics and reconciliation

**What it is.** Open tabs and the phone learn of changes without polling. An
event is a hint to re-read, never data to trust.

| Channel | Kind | Sender | Listener |
|---|---|---|---|
| `org:<organizationId>:inventory` | `postgres_changes` on `inventory_items`, `stock_movements`, `purchase_orders`, `rentals`, `po_imports`, filtered by organization; policies filter events | database | `web/components/realtime/inventory-realtime.tsx` |
| `order:<orderId>` | `postgres_changes`, `UPDATE` | database | `web/components/orders/order-realtime-refresh.tsx` |
| `user:<userId>:notifications` | `postgres_changes` | database | `web/components/dashboard/notification-bell.tsx` |
| `notif-<userId>-<random>` | `postgres_changes` | database | `mobile/app/(drawer)/notifications.tsx` |
| `user:<userId>:perms`, `changed` | broadcast, private | server | `web/components/realtime/permissions-realtime.tsx` |
| `user:<userId>:sessions`, `revoked` | broadcast, private | server | `web/components/realtime/session-revocation-listener.tsx`, `mobile/src/lib/use-session-revocation.ts` |

Broadcasts are built in one file, `web/lib/realtime/broadcast.ts`
(`broadcastPermissionsChanged`, `broadcastSessionsRevoked`), with the service
key, which no browser or phone holds. Private channels are gated by the read
rules of `supabase/migrations/0570_private_realtime_channels.sql`. Messages carry
routing labels only (role, user, permission name, granted). They have no version
field; versions live in cache keys (topic 6) and API fields (topic 4).

**What a tab does on an event.**

1. Inventory tab: `nudge()` starts one refresh at most every `THROTTLE_MS`
   (250 ms) through a server action (`revalidateInventoryViewAction`) that
   expires the list tag and re-renders; `router.refresh()` is the fallback.
2. One transaction can send two events (the item and its movement). The tab
   refreshes once per commit timestamp and drops an event a running refresh covers.
3. Place an Order refreshes only for events of the warehouse it shows, after
   `VISIBILITY_REFRESH_DELAY_MIN_MS` (1,000) plus up to
   `VISIBILITY_REFRESH_DELAY_SPREAD_MS` (3,000), so the first tab's render fills
   the cache for the rest.
4. Permission change: refresh after `PERMISSION_REFRESH_DELAY_MIN_MS` (300) plus
   up to `PERMISSION_REFRESH_DELAY_SPREAD_MS` (1,700), with a toast.

**Hidden-tab rule.** A hidden tab does no work for an event. It marks itself out
of date and refreshes once when it becomes visible (`document.visibilityState`;
the inventory, permissions, order and bell components).

**Phone rule.** The notifications screen reads once per burst
(`createBurstReader`, `BURST_READ_WINDOW_MS` 500, `mobile/src/lib/burst-reader.ts`):
the first event reads at once, events inside the window owe one trailing read,
at most one read is in flight, and nothing is read while the screen is not
focused. A pull-to-refresh reads at once.

**Rule.** Join only after the auth token is on the socket (`ensureRealtimeAuth`,
`web/lib/supabase/realtime-auth.ts`, `mobile/src/lib/realtime-auth.ts`); a
channel joined anonymously filters every event. Send failures are reported and
never fail the request.

**Limits.** `MESSAGES_PER_SEND` 100 and `MOST_ROLE_RECIPIENTS` 1,000 and
`SEND_TIMEOUT_MS` 4,000 (`web/lib/realtime/broadcast.ts`); `ACTION_WATCHDOG_MS`
15,000 (inventory listener). Limits of the hosted realtime service are not in
this repository.

**Read before changing.** The comments in `inventory-realtime.tsx` (commit
dedupe, storefront delay); `web/lib/realtime/broadcast.guard.test.ts` (one
builder of topics); `web/lib/realtime/private-join.ts`.

---

## 6. Media variants and private access

**What it is.** Item photos live in a private bucket
(`buckets.item-images.public = false`, `supabase/config.toml`). Every view uses
a signed address.

**Path.**

1. Upload: mint an address, then record the image
   (`web/app/api/v1/items/[id]/images/upload-url/route.ts`,
   `web/app/api/v1/items/[id]/images/route.ts`; `ItemImagesService`,
   `web/server/services/item-images.ts`). Mints and records are rate limited
   (`ITEM_PHOTO_MINT_LIMIT`, `ITEM_PHOTO_RECORD_LIMIT`, 240 a minute each).
2. An image row holds the master path, a stored thumbnail path and a blur
   placeholder (`thumb_path`, `lqip`;
   `supabase/migrations/0122_item_images_thumb_lqip.sql`).
3. Reading: `primaryImageRowsWithThumbs` and `batchSignPaths`
   (`web/server/services/lib/item-image-signing.ts`) sign in batches of
   `SIGN_PATHS_PER_CALL` (1,000, the storage API's cap) behind a limiter
   (`STORAGE_SIGN_CONCURRENCY` 20, `STORAGE_SIGN_TIMEOUT_MS` 10,000,
   `web/server/services/lib/storage-sign-limiter.ts`).
4. A signed address is valid `SIGNED_URL_TTL_SEC` (30 days); the per-path cache
   keeps one 25 days; a stored value with less than
   `PHOTO_MIN_SIGNATURE_LEFT_SEC` (1 day,
   `web/server/services/lib/photo-signature-age.ts`) left is not served.
5. Order-page maps (item id to thumbnail) are built per organization and
   warehouse: `loadCatalogThumbMapCached` (`web/server/loaders/orders-new-catalog.ts`)
   and `loadPhoneThumbMapCached` (`web/server/loaders/orders-phone-catalog.ts`).

**Stated cache keys.** `unstable_cache` keys an entry on the callback's compiled
text plus key parts, so an unrelated edit in the same chunk could move every
stored address. These callbacks state their own key; it moves only when the
constant is bumped.

| Constant | File | Value |
|---|---|---|
| `ITEM_IMAGE_MASTER_SIGNED_KEY` | `web/server/services/item-images.ts` | `item-image-master-signed-v5` |
| `ITEM_IMAGE_TRANSFORM_SIGNED_KEY` | `web/server/services/item-images.ts` | `item-image-transform-signed-v4` |
| `ORDERS_NEW_THUMB_MAP_KEY`, `ORDERS_NEW_THUMB_MAP_PIECE_KEY` | `web/server/loaders/orders-new-catalog.ts` | `orders-new-thumbmap-v5`, `orders-new-thumbmap-piece-v2` |
| `PHONE_THUMB_MAP_KEY`, `PHONE_THUMB_MAP_PIECE_KEY` | `web/server/loaders/orders-phone-catalog.ts` | `orders-phone-thumbmap-v2`, `orders-phone-thumbmap-piece-v1` |

The maps carry `ordersPhotoMapTag(organizationId)`
(`web/server/services/lib/orders-photo-map-tag.ts`), so a photo write expires
one organization's maps (`web/server/services/lib/orders-photo-map-expiry.ts`).

**Split cache for large maps.** Next stores no `unstable_cache` entry over 2 MB.
When a map's measured size passes `SPLIT_ENTRY_BUDGET_BYTES` (90 percent of
`CACHE_ENTRY_LIMIT_BYTES`), the whole entry becomes a small marker and the list
is stored in 2, 4, 8 or 16 pieces (`SPLIT_COUNTS`), each the rows whose ids fall
in one slice of the uuid space, with the same tags and lifetime
(`web/server/services/lib/split-cache.ts`). A missing piece is read again alone
and is correct on its own; a read never answers short. Entries past 75 percent
of the limit are reported (`CACHE_ENTRY_WARN_BYTES`).

**Rules.** Link pages (`web/app/m/[token]/photo/[n]/route.ts`) sign without the
shared data cache (`primaryImagesWithThumbsWithoutDataCache`, pinned by
`web/app/token-route-cache.guard.test.ts`). A signing failure throws, so a
transient error is not stored for 25 days.

**Limits.** The web and phone maps are not paged and sign every photo of the
warehouse they cover; the platform's response size limit applies to the
phone's answer.

**Read before changing.** The comment blocks above the two signed keys in
`item-images.ts`; `split-cache.ts`; `web/server/loaders/orders-new-catalog.stated-keys.test.ts`.
Change a callback and its pin in the same commit, with the reason.

---

## 7. Background jobs, ownership and recovery

**What it is.** Scheduled routes at `web/app/api/cron/<name>/route.ts`, scheduled
by `apps/web/vercel.json` (`crons`, UTC). Each checks `Authorization: Bearer
<CRON_SECRET>` and fails closed when the secret is unset. They run under a
system context (`web/server/services/lib/system-context.ts`) whose audit rows
are stamped as system work.

| Job | Schedule | Owns |
|---|---|---|
| `drain-outbox` | every 10 min | integration events and webhook delivery; a month-gated valuation pass after the drain |
| `prewarm-orders-catalog` | every 30 min | refills order catalogs and photo maps, longest-unwarmed organization first |
| `restore-points` | daily | per-organization item snapshots (`SNAPSHOT_ITEM_CAP` 50,000, `web/server/services/restore-points.ts`) |
| `auto-reorder`, `recurring-pos`, `auto-archive-zero-stock`, `auto-delete-archived` | daily | purchase orders and archive rules, for organizations that turned them on |
| `daily-briefing`, `weekly-digest`, `schedule-reminders`, `policy-reminders`, `maintenance-draft-reminders` | daily or weekly (`schedule-reminders` every 10 min) | email and push |
| `exception-occurrences`, `embeddings-sweep`, `release-api-key-pauses` | 5 min to hourly | exception detection, search embeddings, due API key pauses |
| `reap-stuck-shipments` | hourly | reconciles carrier shipments stranded mid-purchase; never buys a label again |
| `purge-ai-chat-history` | daily | chat retention; also runs the retry-key and stock-operation retention (both default off) |
| `security-*`, `auth-anomalies`, `audit-anomalies`, `gate-canary`, `ssl-check` | 5 min to daily | monitoring and alerts |

Per-organization daily jobs and the long sweeps set `maxDuration` 300; the rest
60. `apps/web/vercel.json` `functions` gives the orders, purchase orders,
reports and cycle count routes 1,769 MB and `maxDuration` 60.

**Rule: a job may run twice, run late, or be cut.**

- Per-organization jobs stop starting work at a soft deadline well below
  `maxDuration`; work already started finishes. `sweepUntilDeadline`,
  `oldestFirst` and `rotateByClock` in `web/server/services/lib/cron-sweep.ts`,
  with attempt records in `cron_sweep_attempts`
  (`supabase/migrations/0469_cron_sweep_attempts.sql`), put the organizations
  reached longest ago first, so a cut falls on different organizations each run.
  There is no fixed count of organizations per run.
- Once-a-day jobs claim an organization for `DAILY_CLAIM_HOLD_MS` (20 hours,
  `cronAttemptClaimer`), so a second delivery of the same tick, or a manual run
  the same day, finds it held. A claim that cannot be recorded runs unclaimed or
  is skipped, per job (`OnClaimUnavailable`).
- Delivery is at least once: a delivery row is claimed with a compare-and-set on
  `status` and `attempts`, retried with exponential backoff, and marked dead at
  `MAX_ATTEMPTS` (6, `web/server/services/integration-events.ts`). Receivers
  must tolerate a repeat.
- Retention jobs that delete rows run only when their setting is exactly `on`.
- A failed run is reported with counts only; the next run takes what it left.

**Limits.** In `cron-sweep.ts`: `RETRY_FIRST_LIMIT` 3, `REPEATED_FAILURES` 3,
`CLAIM_RETRY_MS` 250, `CLAIM_RETRY_GIVE_UP_AFTER` 3. `ORG_SWEEP_SLOT_MS` (30 min)
in `web/app/api/cron/prewarm-orders-catalog/org-sweep.ts`. Each route states its
own deadline in its header.

**Read before changing.** The header of `cron-sweep.ts` and of the route you
change; `docs/runbooks/disaster-recovery.md`; `docs/runbooks/security-monitoring.md`.
A new job needs a `vercel.json` entry and a route that fails closed without the secret.

---

## 8. Capacity scenarios, measurements, limits and cost

**The harness.** `load-tests/` (rules and options in `load-tests/README.md`):
k6 scenarios in `load-tests/k6/scenarios/`, the runner
`load-tests/k6/run-scale.mjs`, tools in `load-tests/k6/tools/` (`seed.mjs`,
`teardown.mjs`, `check-correctness.mjs`, `explain.mjs`, `report.mjs`).

- It runs only against this machine. Every scenario and tool refuses any address
  but `127.0.0.1` or `[::1]` (`load-tests/k6/lib/safety.js`), and the app under
  test runs under an outbound guard (`load-tests/k6/tools/outbound-guard.cjs`)
  that refuses every other connection. Never aim it at a hosted site.
- Data is made up (a throwaway organization, removed at the end). A run fails on a redirect to sign-in, a 401, a viewer write that is not refused, limited staff seeing another warehouse's item, a resend that does not replay, a failed correctness check afterwards, slowness past the p95 targets, or dropped iterations.
- Scenarios in `load-tests/k6/scenarios/`: `10-roles-workload.js` (actors with think time), `11-cadence-workload.js` (every account acts once per cadence), `12-burst-workload.js` (10 s cadence, 40 percent writes), and single-purpose scenarios 01 to 07. Actors in 10 and accounts in 11 are different loads; do not compare them.

**Run it locally.** Follow "Set up once" and "Run a scale point" in
`load-tests/README.md`: prepare a separate local stack
(`load-tests/k6/tools/prepare-stack.mjs`), write env files outside the repository
(`load-tests/k6/tools/local-env.mjs`), build the app in a worktree with no
`apps/web/.env*` file, then for example:

```
node load-tests/k6/run-scale.mjs --app-env "$STACK/app.env" --accounts 500 --items 5000 \
  --warehouses 4 --steps "steady=30s:8m" --warmup 30s --label "<build>" --out <folder>
```

The output folder gets `report.md` and `report.json`.

**What the lab runs showed** (each line: local lab, made-up data, one machine).

- 500 simulated accounts acting every 30 seconds on 5,000 made-up items, with no
  open tabs, passed the harness thresholds, with screens around 233 ms at the
  95th percentile.
- With open tabs listening for live updates, the local sign-in container failed
  first, so latencies from the runs with tabs are not valid.
- 200 tabs was the most the local stack carried.
- The runs say nothing about the hosted service, real devices, or 500 open tabs.

**Known limits.** Every row is a constant or rule stated above.

| Limit | Value | Where |
|---|---|---|
| Whole-list regime | 2,000 rows web, 1,000 phone | `INSTANT_MODE_MAX_ROWS`, `POSTGREST_MAX_ROWS` |
| Grouping ceiling | 10,000 rows, then plain mode | `KEYSET_UNIT_CEILING`, migration 0631 |
| Page size | 30 units web, 50 units phone, 300 rows | `KEYSET_PAGE_UNITS`, `PAGED_PAGE_UNITS` |
| Items export | 100,000 CSV rows; 1,000 Excel or PDF rows | `web/lib/exports/export-limits.ts` |
| Movements CSV | 10,000 rows | `MOVEMENTS_EXPORT_ROW_CAP` |
| Report PDF | 4,000 rows | `REPORT_PDF_MAX_ROWS` |
| Report read ceilings | 50,000, 50,000, 10,000 | `web/server/services/reports.ts` |
| Cache entry | 2 MB, then 2 to 16 pieces | `cache-entry-size.ts`, `split-cache.ts` (`web/server/services/lib/`) |
| Phone snapshot item pages | 500 to 5,000 per page | `ITEMS_LIMIT_MIN`, `ITEMS_LIMIT_MAX` (`web/app/api/v1/mobile/snapshot/items-paging.ts`) |
| Operation record | 400 days kept; 365-day phone age cap | topic 4 |
| Public order link | first 500 items | `CATALOG_LIMIT` (`web/server/services/public-catalog.ts`) |
| Signed-in database statement time | 8 s, as the adjust route's header states | `web/app/api/v1/items/[id]/adjust/route.ts` |

**Cost.** Cost per action or per user was not measured. No hosting or database
spend figure is stated here, and none should be inferred from the lab runs.

**Read before changing.** `load-tests/README.md` (hard rules first);
`docs/security/perf-baseline.md`; `apps/web/scripts/perf-lab/README.md`. Change a
limit only with a harness run before and after on the same machine, and update
the constant and this table together.
