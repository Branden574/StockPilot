import * as Network from 'expo-network';

import { getAccountDisabled } from './account-disabled-state';
import { accountEpoch } from './account-epoch';
import {
  ADJUST_STOCK_KIND,
  adjustRateLimitedNoted,
  adjustRetriesExhausted,
  adjustSendGate,
  dropAdjustRateLimited,
  forgetAdjustRetryMarks,
  gaveUpQueuedAdjustMessage,
  isRateLimitedAnswer,
  noteAdjustRateLimited,
  noteRefusedBeforeWrite,
  parseQueuedAdjust,
  queuedAdjustRefusalReason,
  refusedQueuedAdjustMessage,
  unconfirmedQueuedAdjustMessage,
  wasAnswered,
} from './adjust-outbox';
import {
  adjustLostAnswersExhausted,
  changedQueuedAdjustMessage,
  conflictQueuedAdjustMessage,
  forgetLostAnswers,
  adjustVerdictFor,
  lostAnswerCount,
  lostAnswerDue,
  lostAnswersQueuedAdjustMessage,
  noteLostAnswer,
  noteServerIgnoredAdjustId,
  noteSnapshotForAdjustIds,
  planAdjustSend,
  readPostAnswer,
  readStatusAnswer,
  readStatusFailure,
  serverAcceptsAdjustIds,
  tooOldQueuedAdjustMessage,
  type AdjustSendPlan,
} from './adjust-operation';
import { api } from './api';
import { COUNT_LINES_TOTAL_SET_SQL, PO_LINE_UPSERT_SQL, readLinesCut } from './lines-cut';
import {
  CYCLE_COUNT_HEADER_UPSERT_SQL,
  CYCLE_COUNT_LINE_UPSERT_SQL,
  CYCLE_COUNT_STALE_LINES_DELETE_SQL,
  UNCONFIRMED_LINES_RELEASE_SQL,
} from './cycle-count-snapshot-sql';
import {
  CACHE_USER_META_KEY,
  cacheOwnerAction,
  PHOTOS_PENDING_META_KEY,
  UNCONFIRMED_ROW_STAMP,
} from './cache-owner';
import {
  currentCacheGeneration,
  deleteOrgData,
  getDb,
  getMeta,
  markCacheUnconfirmed,
  markPhotosCleared,
  setCacheOwner,
  setMeta,
  withDbTransaction,
} from './db';
import {
  BUNDLE_REFILL_META_KEY,
  bundleRefillStep,
  parseBundleRefill,
  serializeBundleRefill,
} from './bundle-refill';
import {
  answeredWithRefusal,
  classifyDrainFailure,
  keptForSetUpCheck,
  keptRowDue,
} from './drain-failure';
import {
  ENABLED_MODULES_META_KEY,
  refreshEnabledModules,
  rereadFailedEnabledModules,
} from './enabled-modules';
import {
  EFFECTIVE_PERMISSIONS_META_KEY,
  refreshEffectivePermissions,
  rereadFailedEffectivePermissions,
} from './use-effective-permissions';
import { OutboxSessionChangedError, OWNED_BY_USER_SQL, outboxSendDecision } from './outbox-scope';
import { clearPhotoCaches, wipeWithPhotoCaches } from './photo-cache-wipe';
import { listPending, markFailed, markHeld, markOk, markRejected, markSending } from './queue';
import { removedWorkspaceParkedMessage } from './removed-workspace-parking';
import { liveOutboxScope } from './session-scope';
import { setUpHoldIn } from './set-up-hold';
import {
  FULL_PULL_OWED_META_KEY,
  pageOneCursor,
  parseProgress,
  progressUsable,
  PULL_PROGRESS_META_KEY,
  readLaterPage,
  sameAccountAndWorkspace,
  serializeProgress,
  snapshotPath,
  type PullProgress,
} from './snapshot-paging';
import {
  forgetRowRefusal,
  keptRefusalNoted,
  noteKeptRefusal,
  removalRecheckDue,
  requestSetUpInputsRead,
  setUpAnswerAfterRefusal,
} from './set-up-inputs';
import { requestSyncBadgeRecount } from './sync-badge';
import { unconfirmedStock } from './unconfirmed-stock';
import { refreshCacheOwner } from './use-cache-owner';
import { WAREHOUSE_SCOPE_META_KEY, refreshWarehouseScope } from './warehouse-scope';

/**
 * Two-direction sync engine.
 *
 *   Pull: hit /api/v1/mobile/snapshot?since=… → upsert into local SQLite.
 *         Tracked via meta('last_synced_at').
 *
 *   Push: drain pending_actions in age order, hit each kind's matching
 *         endpoint with the idempotency_key from the row. On 2xx, delete
 *         the row. A definitive refusal (drain-failure.ts: 400/403/409/422,
 *         a 404 with our code, a 401 on a disabled account) is REJECTED —
 *         terminal, parked in Unsent work. Anything else is failed and
 *         retried next tick. `adjust_stock` rows follow their own at-most-once
 *         rules instead (adjust-outbox.ts): their route cannot recognise a
 *         replay, so a send that may have landed is parked, never re-sent.
 */

interface SnapshotResponse {
  serverTime: string;
  /**
   * This server applies a quick stock adjustment that carries an operation id
   * once, and answers a repeat of it without moving the stock again (F11-4).
   * Absent from servers before it; read only through noteSnapshotForAdjustIds
   * (adjust-operation.ts), where absent means false.
   */
  acceptsAdjustOperationIds?: boolean;
  /**
   * The org's enabled module ids. Drives the drawer (derived from the
   * shared @stockpilot/core registry) + gates the optional bottom tabs.
   * Absent in snapshots cached before this field existed — readers must
   * default (the drawer/tab consumers fall back to DEFAULT_MODULE_IDS).
   */
  enabledModules: string[];
  /**
   * The user's effective permission set (role defaults + org overrides). Drives
   * the drawer's permission-based nav gating. Absent in snapshots cached before
   * this field existed — readers default to "not loaded" (fall back to the
   * static role permissions, today's behavior).
   */
  permissions?: string[];
  /**
   * The user's warehouse scoping (role + user_warehouse_assignments, computed
   * server-side). Drives the Items screen's scoped-view banner. Absent in
   * snapshots from servers pre-dating this field — readers must treat missing
   * as "not loaded" (no banner), never as all-access or as zero warehouses.
   */
  warehouseScope?: { hasAllAccess: boolean; warehouseNames: string[] };
  warehouses: { id: string; name: string }[];
  items: {
    id: string;
    sku: string;
    name: string;
    barcode: string | null;
    quantityOnHand: number;
    unitCost: number;
    warehouseId: string | null;
    itemType: string | null;
  }[];
  openPOs: {
    id: string;
    /** Set only when the order's lines were not read in full (lines-cut.ts). */
    linesCut?: boolean;
    lineCount?: number;
    poNumber: string | null;
    status: string;
    expectedAt: string | null;
    warehouseId: string | null;
    lines: {
      id: string;
      itemId: string;
      qtyOrdered: number;
      qtyReceived: number;
      unitCost: number;
    }[];
  }[];
  openCycleCounts: {
    id: string;
    /** As an order's: set only when the count's lines were not read in full. */
    linesCut?: boolean;
    lineCount?: number;
    /** Permanent reference number (server 0358). Absent from older servers. */
    countNumber?: number | null;
    status: string;
    warehouseId: string | null;
    startedAt: string;
    assignedTo: string | null;
    notes: string | null;
    lines: {
      id: string;
      itemId: string;
      expected: number;
      counted: number | null;
    }[];
  }[];
  bundles: {
    id: string;
    name: string;
    sku: string | null;
    preassemblyEnabled: boolean;
    phantomItemId: string | null;
    phantomQty: number;
    phantomWarehouseId: string | null;
    components: { itemId: string; quantity: number; isOptional: boolean }[];
  }[];
  /**
   * Ids of items that LEFT scope since `since` (archived, deleted, or moved
   * out of the caller's warehouse access). The snapshot route documents this
   * as `deletedItemIds` "(future)" and does not emit it yet — the reader below
   * accepts it under this name and treats a missing/malformed value as "the
   * server told us nothing", which is exactly today's behaviour. See the
   * reconciliation block in pullSnapshot for why a delta response otherwise
   * cannot express a removal.
   */
  removedItemIds?: string[];
  /**
   * The org's COMPLETE active-bundle id list, independent of `since`. Also not
   * emitted yet. When present it is authoritative: anything local and absent
   * from it was deactivated/archived and is deleted, even on a delta pull.
   */
  activeBundleIds?: string[];
  /**
   * Only on a request that asked for pages (itemsLimit): the last item id of
   * this page, present only when more items remain. No cursor means the items
   * are complete (snapshot-paging.ts).
   */
  itemsNextCursor?: string;
  /**
   * Only on a request that asked for pages: `removedItemIds` is not the
   * complete list of removals. The next pull is a full one.
   */
  removedCut?: boolean;
}

/**
 * The snapshot route's own `.limit(50)` on open cycle counts, mirrored here as
 * a TRUNCATION guard (see the reconciliation block). If the route ever raises
 * its limit this stays conservative — we prune less, never more.
 */
const SNAPSHOT_CYCLE_COUNT_LIMIT = 50;

/**
 * PostgREST clamps every response to `[api] max_rows = 1000`, and the
 * snapshot's bundles query has no explicit limit of its own — so a 1000-row
 * bundle payload may be a truncated page rather than the whole set. Same
 * truncation guard.
 */
const POSTGREST_MAX_ROWS = 1000;

/*
 * ── Removal SQL (SP-081) ───────────────────────────────────────────────────
 *
 * Exported so the statements can be exercised against a real SQLite in
 * sync.snapshot-removals.test.ts — the same posture as
 * cycle-count-snapshot-sql.ts: the SQL is where this bug lives, so the SQL is
 * what the test runs.
 *
 * `not in (select value from json_each(?))` is NULL-safe here because every id
 * compared is a NOT NULL primary key and json_each never yields NULL for a
 * string array — a NULL anywhere in a NOT IN list would make the whole
 * predicate false and quietly disable the delete.
 */

/** Params: (json array of the count ids the server still lists). */
export const STALE_CYCLE_COUNT_LINES_DELETE_SQL = `
  delete from cycle_count_lines
   where count_id not in (select value from json_each(?))
     and count_id not in (
       select count_id from cycle_count_lines where local_dirty = 1
     )`;

/** Params: (json array of the count ids the server still lists). */
export const STALE_CYCLE_COUNTS_DELETE_SQL = `
  delete from cycle_counts
   where id not in (select value from json_each(?))
     and id not in (
       select count_id from cycle_count_lines where local_dirty = 1
     )`;

/** Params: (json array of the bundle ids that are still active). */
export const STALE_BUNDLE_COMPONENTS_DELETE_SQL = `
  delete from bundle_components
   where bundle_id not in (select value from json_each(?))`;

/** Params: (json array of the bundle ids that are still active). */
export const STALE_BUNDLES_DELETE_SQL = `
  delete from bundles where id not in (select value from json_each(?))`;

/** Params: (json array of item ids the server says are gone). */
export const REMOVED_ITEMS_DELETE_SQL = `
  delete from items where id in (select value from json_each(?))`;

/*
 * Full-pull sweeps. Every row a pull writes gets `last_synced_at = now`, so
 * after a FULL pull anything still carrying an older stamp is a row the server
 * did not return — i.e. it left scope. Cheaper and safer than shipping a
 * 50k-id JSON array as a query parameter.
 */

/** Params: (this pull's `now`). */
export const STALE_ITEMS_SWEEP_SQL = `delete from items where last_synced_at < ?`;

/** Params: (this pull's `now`). Run BEFORE the bundles sweep — it reads them. */
export const STALE_BUNDLE_COMPONENTS_SWEEP_SQL = `
  delete from bundle_components
   where bundle_id in (select id from bundles where last_synced_at < ?)`;

/** Params: (this pull's `now`). */
export const STALE_BUNDLES_SWEEP_SQL = `delete from bundles where last_synced_at < ?`;

/*
 * ── Unconfirmed rows: a cache adopted with no owner recorded ──────────────
 *
 * A pull that found no record of whose cache this is marked every cached row
 * UNCONFIRMED_ROW_STAMP (db.ts markCacheUnconfirmed, cache-owner.ts): they can
 * be another account's. The FULL pull that follows keeps what it returns for
 * this account (each row it writes is stamped again) and drops every other
 * marked row. What a full pull already swept, table by table, and what these
 * statements add:
 *   - items: every item it did not return (STALE_ITEMS_SWEEP_SQL; the route
 *     pages them, so the list is never cut short). Nothing to add: the mark
 *     is older than any pull, where a stamp from a clock that ran ahead
 *     would not be;
 *   - warehouses: replaced, but only by a non-empty list; a full pull now
 *     replaces it with an empty one too (below);
 *   - POs and their lines: never swept (the route caps them at 200). Marked
 *     ones the pull did not return now go;
 *   - counts and their lines: those it does not list, but only below its
 *     page of 50, and never one with a dirty line, whoever made it. Marked
 *     ones it did not return now go, at any page size, unless this account
 *     still has an unsent entry for them in the outbox: its own work, and
 *     what the count screen shows of it (the drain sends from the queued row
 *     alone). Before the upserts, an edit on a marked count that is not this
 *     account's is released, its number with it, so the server's value
 *     replaces it, and a kept count the pull does not return shows that line
 *     as not counted (cycle-count-snapshot-sql.ts UNCONFIRMED_LINES_RELEASE_SQL);
 *   - kits and their components: those not in the org's complete active list
 *     when the answer carries one, else those it did not return, below a
 *     page of 1000. Marked ones it did not return now go at any size: a kit
 *     past that page that is still active was cached on another timeline,
 *     and the cursor this pull sets would never bring the changes it missed
 *     (a fresh install holds none past the page either).
 * A count is kept on the outbox's rule for whose a row is (OWNED_BY_USER_SQL:
 * this account's, or a legacy row with no owner, which whoever drains it
 * first sends as its own); a row queued by another account keeps nothing,
 * and itself stays held for that account. The organization is not checked:
 * every workspace change wipes the cached counts (deleteOrgData), so a count
 * still cached was cached in this workspace. Items, POs and kits keep nothing
 * for a queued row: those rows are sent from their payload, and no screen
 * reads a cached PO.
 *
 * Every queued-row test is NOT EXISTS, never NOT IN: one row whose payload
 * names no count makes `not in (...)` NULL for every row, and the statement
 * would quietly keep everything.
 */

/** Params: (live user id). Run BEFORE UNCONFIRMED_COUNTS_DELETE_SQL: it reads them. */
export const UNCONFIRMED_COUNT_LINES_DELETE_SQL = `
  delete from cycle_count_lines
   where count_id in (
     select id from cycle_counts
      where last_synced_at = ${UNCONFIRMED_ROW_STAMP}
        and not exists (
          select 1 from pending_actions
           where kind = 'record_count'
             and status in ('pending', 'failed', 'sending')
             and json_extract(payload_json, '$.cycleCountId') = cycle_counts.id
             and ${OWNED_BY_USER_SQL}
        )
   )`;

/** Params: (live user id). */
export const UNCONFIRMED_COUNTS_DELETE_SQL = `
  delete from cycle_counts
   where last_synced_at = ${UNCONFIRMED_ROW_STAMP}
     and not exists (
       select 1 from pending_actions
        where kind = 'record_count'
          and status in ('pending', 'failed', 'sending')
          and json_extract(payload_json, '$.cycleCountId') = cycle_counts.id
          and ${OWNED_BY_USER_SQL}
     )`;

/** No params. Run BEFORE UNCONFIRMED_POS_DELETE_SQL: it reads them. */
export const UNCONFIRMED_PO_LINES_DELETE_SQL = `
  delete from po_lines
   where po_id in (select id from purchase_orders where last_synced_at = ${UNCONFIRMED_ROW_STAMP})`;

/** No params. */
export const UNCONFIRMED_POS_DELETE_SQL = `
  delete from purchase_orders where last_synced_at = ${UNCONFIRMED_ROW_STAMP}`;

/** No params. Run BEFORE UNCONFIRMED_BUNDLES_DELETE_SQL: it reads them. */
export const UNCONFIRMED_BUNDLE_COMPONENTS_DELETE_SQL = `
  delete from bundle_components
   where bundle_id in (select id from bundles where last_synced_at = ${UNCONFIRMED_ROW_STAMP})`;

/** No params. */
export const UNCONFIRMED_BUNDLES_DELETE_SQL = `
  delete from bundles where last_synced_at = ${UNCONFIRMED_ROW_STAMP}`;

export async function isOnline(): Promise<boolean> {
  try {
    const state = await Network.getNetworkStateAsync();
    return Boolean(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return true; // Assume online if the API fails — better to attempt than skip.
  }
}


/**
 * Pull the org snapshot into local SQLite.
 *
 * @param force When true, ignore the persisted `last_synced_at` cursor and
 *   request a FULL snapshot (no `?since`). Used on an org switch: the cursor
 *   belongs to the prior org's timeline, so a delta pull would be wrong — the
 *   caller (`setActiveOrg`) has already wiped the local cache, so a full pull
 *   re-scopes every table to the newly-active org. Set here too by the
 *   cache-owner reset and adopt below.
 */
export async function pullSnapshot(
  force = false,
): Promise<{ items: number; pos: number; counts: number; bundles: number } | null> {
  // Noted before the account is read (account-epoch.ts): once the signed-in
  // account changes, this pull's answer belongs to an account that has left,
  // and is discarded like an answer for a wiped cache (`moved` below). A
  // session that ends without a wipe ("Use password instead", "Use a
  // different account", a revoked session, an expired refresh token) moves no
  // cache generation, so the generation alone let that answer be written and
  // recorded as the cache's while the next account was signed in.
  const epochAtStart = accountEpoch();
  // WHOSE cache (cache-owner.ts). Checked before the network check: an
  // offline sign-in as another account must not show the last account's rows
  // either. Another account's cache is cleared and pulled again in full, never
  // delta-pulled from their cursor.
  const { userId: liveUserId, stepUpOwed } = await liveOutboxScope();
  // The session still owes its authenticator code (docket S43b): nothing is
  // read for it. Before the cache-owner check on purpose: the cache on the
  // device is left exactly as it is until the code is entered, and the first
  // sync after that resets or adopts it as usual.
  if (stepUpOwed) return null;
  // The authenticator set-up hold is up (set-up-hold.ts): nothing is read for
  // it either, whoever asked (a workspace load or switch, a sign-out), and the
  // cache is left as it is. The drain that follows in syncNow keeps its
  // per-row rule.
  if (setUpHoldIn(liveUserId)) return null;
  const ownerAction = liveUserId
    ? cacheOwnerAction(
        await getMeta(CACHE_USER_META_KEY),
        liveUserId,
        (await getMeta(PHOTOS_PENDING_META_KEY)) !== null,
      )
    : 'keep';
  if (liveUserId && ownerAction === 'reset') {
    // The previous account's photos go with its rows (photo-cache-wipe.ts):
    // the ways a session ends without a wipe all reach this pull.
    const photosCleared = await wipeWithPhotoCaches(deleteOrgData);
    // Nothing of the previous account is left now but, perhaps, photos the
    // clear could not remove, so the emptied cache is this account's,
    // recorded before the pull is sent (cache-owner.ts). deleteOrgData keeps
    // the record (a same-account wipe keeps the photos, so it keeps the record
    // of whose they are), and left alone it would still name the previous
    // account after a pull that fails here (offline, a timeout): every later
    // tick would reset again, before its network check, and wipe what this
    // account has cached since, such as a count it opened to work on offline.
    // A wipe that threw never reaches this line: the previous account stays
    // recorded and the next pull resets again.
    //
    // Recorded whatever the photo clear did, with the clear owed when it
    // failed (B18 review of 254fb9c72). The record forgotten instead left the
    // rows this pull is about to write with no owner recorded, and after this
    // account's session ended without a wipe, the next account's pull adopted
    // them rather than resetting them, and read them offline. Owed, this
    // account's own pulls clear the photos again until a clear works, and
    // nothing more ('clear-photos' below).
    await setCacheOwner(liveUserId, photosCleared);
    force = true;
    // The live readers still hold the previous account's modules, permissions
    // and warehouse banner in memory; the persisted values are gone, so they
    // fall back to their defaults now rather than whenever (or if) this pull
    // lands. Same as a workspace switch does after its wipe.
    refreshEnabledModules();
    refreshEffectivePermissions();
    refreshWarehouseScope();
    void refreshCacheOwner();
  }
  if (liveUserId && ownerAction === 'adopt') {
    // No owner recorded: a fresh install, a cache a sign-out or an eviction
    // emptied after clearing its photos, or one an older release left, whose
    // wipes forgot the record and kept the photos (cache-owner.ts). Those can
    // be anyone's, so the photos and photo links go. No SQLite wipe runs here,
    // so the photo wipe is a step of its own, and it goes first, as before
    // every SQLite wipe.
    const photosCleared = await clearPhotoCaches();
    // Nor are the rows known to be this account's (B18 review of 43256f0da):
    // an older release's switch, repair or Clear erased the record while rows
    // cached after them stayed, and any later path that loses the record
    // leaves the rows, the delta cursor and the persisted scope together. So
    // the cursor and the persisted values go now, offline too, and every row
    // is marked unconfirmed (db.ts markCacheUnconfirmed); this pull goes in
    // FULL, and keeps of the marked rows what it returns for this account and
    // the counts this account still has an unsent entry for (below). Not a
    // reset: offline nothing is pulled, and a wipe would take this account's
    // own count, opened before this pull, with it. Run whether or not the
    // photo clear worked: the pull is never skipped for it.
    await markCacheUnconfirmed();
    // Then this account is recorded, before the pull is sent, as at the
    // reset. Left unrecorded until a pull landed, an account whose pulls kept
    // failing (a timeout on weak Wi-Fi, a 500) drew photos the screens sign
    // straight from storage, and after its session ended without a wipe the
    // next account adopted them too. Recorded once the clear has answered: an
    // app closed during the clear adopts, and clears, again at its next pull.
    // And whatever it answered, with the clear owed when it failed, as at the
    // reset: left unrecorded (as at 254fb9c72), this account's rows were the
    // next account's to adopt, and every tick adopted again, forgetting this
    // account's own cursor and persisted values and pulling in full.
    await setCacheOwner(liveUserId, photosCleared);
    force = true;
    // The persisted modules, permissions and warehouse scope are gone, so the
    // live readers fall back to their defaults now, as at the reset.
    refreshEnabledModules();
    refreshEffectivePermissions();
    refreshWarehouseScope();
    void refreshCacheOwner();
  }
  if (liveUserId && ownerAction === 'clear-photos') {
    // This account's own cache, with a photo clear still owed: the one its
    // reset or its adopt made failed, so earlier accounts' photos may still
    // be on the device (cache-owner.ts). Cleared again, offline too, and
    // nothing else: the rows, the cursor and the persisted values are this
    // account's, recorded as such. The record of the clear owed goes only
    // once a clear works; an app closed before then tries again.
    if (await clearPhotoCaches()) await markPhotosCleared();
  }

  if (!(await isOnline())) return null;

  // A kit the server lists as active was missing from the phone after an
  // earlier pull (bundle-refill.ts): this pull goes in full, once, to fetch it.
  if (!force && parseBundleRefill(await getMeta(BUNDLE_REFILL_META_KEY)).fullPullOwed) {
    force = true;
  }

  // The server said its list of removed items was not complete (removedCut):
  // this pull is a full one, and the flag stays until a full pull completes.
  if (!force && ((await getMeta(FULL_PULL_OWED_META_KEY)) ?? '') !== '') {
    force = true;
  }

  // Noted before the cursor is read and before api() reads the workspace
  // header: any cache wipe asked for after this point (a workspace switch or
  // repair, a sign-out) makes this answer stale. See db.ts cacheGeneration.
  const generationAtRequest = currentCacheGeneration();
  // The workspace this pull is for, read beside the generation: the record of
  // a pull of several pages names it, and its later pages are asked for under it.
  const liveOrgId = (await liveOutboxScope()).orgId;
  // Once the generation moves (a wipe was asked for), the pull stops writing
  // and lets its transaction COMMIT what already ran: the wipe is queued right
  // behind this transaction and clears those rows. A ROLLBACK would also undo
  // plain writes other flows made on the shared connection meanwhile (the
  // outbox rejection at account eviction, a receipt queued offline).
  //
  // The same once the signed-in account changes (epochAtStart above). No wipe
  // is queued behind it then, and none is needed: what already ran is this
  // account's own rows, still recorded as its cache, so the next account's
  // first sync, which waits for this one (syncNow), resets them, and the same
  // account signing in again keeps them.
  let stale = false;
  const moved = () =>
    (stale ||= currentCacheGeneration() !== generationAtRequest || accountEpoch() !== epochAtStart);

  // A pull of several pages that stopped part way (snapshot-paging.ts): this
  // device's own, for this account and workspace, and young enough, it is
  // CONTINUED from the page after the last one written, with its stamp and its
  // cursor, whatever a delta would have asked. This takes precedence over
  // starting a delta. Any other record is dropped here and the pull is decided
  // as it always was.
  const savedProgressRaw = await getMeta(PULL_PROGRESS_META_KEY);
  if (savedProgressRaw) {
    const saved = parseProgress(savedProgressRaw);
    const usable =
      saved !== null &&
      progressUsable(saved, {
        userId: liveUserId,
        orgId: liveOrgId,
        generation: generationAtRequest,
        epoch: epochAtStart,
        now: Date.now(),
      });
    if (usable) {
      return continuePagedPull(await getDb(), saved, savedProgressRaw, moved);
    }
    await dropPullProgress(await getDb(), moved);
  }

  const since = force ? null : await getMeta('last_synced_at');
  const path = snapshotPath(since, null);

  let snap: SnapshotResponse;
  try {
    // Answered for the account recorded as the cache's owner below, or not at
    // all: a session that changed since the check refuses before sending.
    snap = await api<SnapshotResponse>(path, liveUserId ? { asUserId: liveUserId } : {});
    // What this server does with an operation id on a queued adjustment,
    // learned from its own answer and never guessed (adjust-operation.ts).
    noteSnapshotForAdjustIds(snap);
    // This pull is the drain's probe of the link (adjust-outbox.ts
    // adjustSendGate): queued stock adjustments, which cannot be retried, are
    // handed off only after the server has just answered this phone.
    adjustSendGate.serverAnswered();
  } catch (e) {
    // Any HTTP status is an answer: the round trip worked. No status is a
    // network error or a timeout, and the drain that follows sends no queued
    // adjustment into it.
    if (wasAnswered(e)) adjustSendGate.serverAnswered();
    else adjustSendGate.noAnswer();
    console.warn('[sync] snapshot pull failed', e);
    return null;
  }

  // More pages follow only when the answer says so. An answer with no cursor
  // is complete, and is applied as it always was. A cursor that is not an id
  // is an answer this phone cannot trust to be complete: none of it is
  // applied (a sweep on a partial page would delete what is still there).
  const pageOne = pageOneCursor(snap);
  if (pageOne.kind === 'invalid') {
    console.warn('[sync] snapshot answer named a next page this phone cannot read; it was discarded');
    return null;
  }
  const pagedFrom = pageOne.kind === 'more' ? pageOne.cursor : null;
  // The pull's progress record, when it has more pages: written with page
  // one's rows, in the same transaction.
  let progress: PullProgress | null = null;

  const db = await getDb();
  const now = Date.now();
  let modulesChanged = false;
  let permissionsChanged = false;
  let scopeChanged = false;
  // Active kits a full pull still did not send (bundle-refill.ts), reported
  // once the pull has committed.
  let kitsStillMissing: string[] | null = null;

  await withDbTransaction(db, async () => {
    // A wipe asked for while the request was out (a workspace switch or
    // repair, a sign-out) means this answer belongs to a cache that no longer
    // exists: writing it would put the old workspace's rows, cursor, modules
    // and permissions under the new one, or a signed-out user's under the next.
    // A change of account while it was out means it belongs to an account
    // that has left: written, it stood under the next account, recorded as
    // the cache's, until that account's reset.
    if (moved()) return;
    // A wipe asked for just BEFORE this pull began can still have run after
    // the cursor was read: a delta built on a cleared cursor would commit a
    // partial cache with a fresh cursor that never back-fills.
    if (since !== null && (await getMeta('last_synced_at')) !== since) {
      stale = true;
      return;
    }

    // A cache adopted with no owner recorded (cache-owner.ts): another
    // account's unsent edit on a count must not stand as this account's once
    // the server's value is here. Before the upserts, while the marks are
    // there (cycle-count-snapshot-sql.ts). The pull after an adopt is
    // always a full one (the adopt forgets the cursor); on a cache no adopt
    // marked, this changes nothing.
    if (since === null) {
      await db.runAsync(UNCONFIRMED_LINES_RELEASE_SQL, [liveUserId]);
    }

    // Warehouses (full replace for simplicity — small set). A FULL pull
    // replaces the list even when it is empty: the route sends this account's
    // complete list on every pull (never since-filtered), and [] for an
    // account narrowed to no warehouse. A full pull follows a wipe, a fresh
    // install or an adopt, so the only list this can empty is one the cache
    // adopted, possibly another account's warehouses (cache-owner.ts).
    if (since === null || snap.warehouses.length > 0) {
      await db.runAsync('delete from warehouses');
      for (const w of snap.warehouses) {
        if (moved()) return;
        await db.runAsync(
          'insert into warehouses (id, name) values (?, ?)',
          [w.id, w.name],
        );
      }
    }

    // Items (upsert on id)
    if (!(await writeItems(db, snap.items, now, moved))) return;

    // POs + lines (replace on PO id)
    for (const p of snap.openPOs) {
      if (moved()) return;
      await db.runAsync(
        `insert or replace into purchase_orders
         (id, po_number, status, warehouse_id, expected_at, last_synced_at)
         values (?, ?, ?, ?, ?, ?)`,
        [p.id, p.poNumber, p.status, p.warehouseId, p.expectedAt, now],
      );
      // An order whose lines were cut keeps the lines already stored: the
      // snapshot carries the first 1,000 only, and replacing them would drop
      // the rest (lines-cut.ts). A whole order replaces its lines as before.
      const poCut = readLinesCut(p).cut;
      if (!poCut) await db.runAsync('delete from po_lines where po_id = ?', [p.id]);
      for (const l of p.lines) {
        if (moved()) return;
        await db.runAsync(
          poCut
            ? PO_LINE_UPSERT_SQL
            : `insert into po_lines
           (id, po_id, item_id, qty_ordered, qty_received, unit_cost)
           values (?, ?, ?, ?, ?, ?)`,
          [l.id, p.id, l.itemId, l.qtyOrdered, l.qtyReceived, l.unitCost],
        );
      }
    }

    // Cycle counts + lines — UPSERT, never replace. `insert or replace` is a
    // DELETE + INSERT in SQLite and the delete-then-reinsert of lines was
    // worse: together they wiped cached_at, warehouse_name, item names and —
    // the real damage — local_dirty and the operator's unsynced counted value,
    // every 60 s, on every open count. The statements and their rules are
    // documented and tested in cycle-count-snapshot-sql.ts.
    for (const c of snap.openCycleCounts) {
      if (moved()) return;
      await db.runAsync(CYCLE_COUNT_HEADER_UPSERT_SQL, [
        c.id,
        c.status,
        c.warehouseId,
        c.startedAt,
        c.assignedTo,
        c.notes,
        c.countNumber ?? null,
        now,
      ]);
      for (const l of c.lines) {
        if (moved()) return;
        await db.runAsync(CYCLE_COUNT_LINE_UPSERT_SQL, [
          l.id,
          c.id,
          l.itemId,
          l.expected,
          l.counted,
        ]);
      }
      // A count whose lines were cut keeps the lines already stored (the
      // count screen's own read of the rest), and says how many it has: the
      // snapshot carried the first 1,000 only (lines-cut.ts). A whole count is
      // trimmed to what the snapshot lists, as before.
      const cut = readLinesCut(c);
      if (!cut.cut) {
        await db.runAsync(CYCLE_COUNT_STALE_LINES_DELETE_SQL, [
          c.id,
          JSON.stringify(c.lines.map((l) => l.id)),
        ]);
      }
      try {
        await db.runAsync(COUNT_LINES_TOTAL_SET_SQL, [cut.total, c.id]);
      } catch (e) {
        // A display column that could not be added (db.ts addDisplayColumn):
        // the lines are kept all the same, and the pull goes on.
        console.warn('[sync] could not store a count line total', e);
      }
    }

    // Bundles + components (replace on bundle id)
    for (const b of snap.bundles) {
      if (moved()) return;
      await db.runAsync(
        `insert or replace into bundles
         (id, name, sku, preassembly_enabled, phantom_item_id,
          phantom_qty, phantom_warehouse_id, last_synced_at)
         values (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          b.id,
          b.name,
          b.sku,
          b.preassemblyEnabled ? 1 : 0,
          b.phantomItemId,
          b.phantomQty,
          b.phantomWarehouseId,
          now,
        ],
      );
      await db.runAsync('delete from bundle_components where bundle_id = ?', [b.id]);
      for (const comp of b.components) {
        if (moved()) return;
        await db.runAsync(
          `insert into bundle_components
           (bundle_id, item_id, quantity, is_optional)
           values (?, ?, ?, ?)`,
          [b.id, comp.itemId, comp.quantity, comp.isOptional ? 1 : 0],
        );
      }
    }

    // ── Reconcile REMOVALS (SP-081) ────────────────────────────────────
    //
    if (moved()) return;
    // Everything above only ever UPSERTS. A row that leaves the server's
    // scope — an item archived or deleted, a count posted or cancelled, a
    // bundle deactivated — simply stops appearing in the payload, and the
    // only local delete in the whole app was clearOrgScopedTables (org
    // switch / sign-out). So the phone kept showing an archived bundle in
    // the Bundles list; a staffer opened it, enqueued a distribute, and the
    // server refused it ("This bundle is archived or inactive.") — terminal
    // work parked in Unsent work, from a row that should not have been on
    // the device at all.
    //
    // What may be reconciled depends on what the payload PROVES:
    //
    //   • openCycleCounts carries NO `since` filter server-side (the route
    //     builds it from status='in_progress' + warehouse scope only), so
    //     every pull returns the caller's COMPLETE open list. Absence IS
    //     proof of removal — reconcile on every pull.
    //   • items / openPOs / bundles ARE `since`-filtered: on a delta pull an
    //     untouched row is simply not in the payload, so absence proves
    //     nothing. They are reconciled only against a FULL pull, or against
    //     the explicit removal lists once the route emits them.
    //   • POs are deliberately left alone: the route filters them by status
    //     AND caps them at 200, so its response is not a complete set under
    //     either rule.

    // Cycle counts. A count still holding a local_dirty line is the
    // operator's own unsynced work waiting on the outbox — never delete it
    // here (same rule CYCLE_COUNT_STALE_LINES_DELETE_SQL already encodes for
    // lines); the outbox settles it and a later pull removes it.
    if (snap.openCycleCounts.length < SNAPSHOT_CYCLE_COUNT_LIMIT) {
      const openCountIds = JSON.stringify(snap.openCycleCounts.map((c) => c.id));
      await db.runAsync(STALE_CYCLE_COUNT_LINES_DELETE_SQL, [openCountIds]);
      await db.runAsync(STALE_CYCLE_COUNTS_DELETE_SQL, [openCountIds]);
    }

    // Items the server explicitly reported as gone (delta-safe; no-op until
    // the route emits the field).
    if (Array.isArray(snap.removedItemIds) && snap.removedItemIds.length > 0) {
      await db.runAsync(REMOVED_ITEMS_DELETE_SQL, [
        JSON.stringify(snap.removedItemIds.filter((id) => typeof id === 'string')),
      ]);
    }

    // The authoritative active-bundle list, when the server sends one.
    if (Array.isArray(snap.activeBundleIds)) {
      const activeIds = JSON.stringify(
        snap.activeBundleIds.filter((id) => typeof id === 'string'),
      );
      await db.runAsync(STALE_BUNDLE_COMPONENTS_DELETE_SQL, [activeIds]);
      await db.runAsync(STALE_BUNDLES_DELETE_SQL, [activeIds]);
    }

    // A kit the list names that the phone does not hold (it was dropped
    // while the member could not see kits, and has not changed since): the
    // next pull goes in full, once. A full pull ends that request whatever its
    // answer says about kits, a missing list included (bundle-refill.ts).
    {
      const listed = Array.isArray(snap.activeBundleIds)
        ? snap.activeBundleIds.filter((id): id is string => typeof id === 'string')
        : null;
      const cached =
        listed === null ? [] : await db.getAllAsync<{ id: string }>('select id from bundles');
      const prevRefill = await getMeta(BUNDLE_REFILL_META_KEY);
      const refill = bundleRefillStep({
        fullPull: since === null,
        activeIds: listed,
        cachedIds: new Set(cached.map((r) => r.id)),
        previous: parseBundleRefill(prevRefill),
      });
      const nextRefill = serializeBundleRefill(refill.next);
      if (nextRefill !== prevRefill) await setMeta(BUNDLE_REFILL_META_KEY, nextRefill);
      kitsStillMissing = refill.stillMissing;
    }

    // Full pull: everything the server returned was just stamped with `now`,
    // so an older stamp means "the server no longer lists this row". A pull of
    // more pages does this once, after its last page (continuePagedPull): the
    // later pages' rows are not here yet.
    if (since === null && pagedFrom === null) {
      // bundles are ONE query with no explicit limit: at exactly max_rows we
      // cannot tell a complete set from a truncated page, and sweeping a
      // truncated page would delete live bundles on every full pull.
      const sweepBundles =
        snap.bundles.length < POSTGREST_MAX_ROWS && !Array.isArray(snap.activeBundleIds);
      if (!(await fullPullEndSteps(db, now, sweepBundles, liveUserId, moved))) return;
    }

    if (moved()) return;
    // The server said its removal list was cut: the next pull is a full one.
    // Set with this answer's own writes. A full pull needs no such flag (it
    // reads everything), and clears one that is set once it has completed.
    if (snap.removedCut === true && since !== null) {
      await setMeta(FULL_PULL_OWED_META_KEY, '1');
    }
    if (pagedFrom !== null) {
      // More pages follow: the cursor is written with the last of them, from
      // this answer's serverTime, and this record says where to go on.
      progress = {
        v: 1,
        t0: snap.serverTime,
        stamp: now,
        afterId: pagedFrom,
        userId: liveUserId,
        orgId: liveOrgId,
        generation: generationAtRequest,
        epoch: epochAtStart,
        startedAt: now,
        mode: since === null ? 'full' : 'delta',
        since,
        sweepBundles:
          since === null &&
          snap.bundles.length < POSTGREST_MAX_ROWS &&
          !Array.isArray(snap.activeBundleIds),
        stored: snap.items.length,
      };
      await setMeta(PULL_PROGRESS_META_KEY, serializeProgress(progress));
    } else {
      // The cursor, modules, permissions and warehouse scope are part of the
      // same answer, so they are written only when the rows were.
      await setMeta('last_synced_at', snap.serverTime);
      if (since === null) await clearFullPullOwed();
    }
    // ...and so is whose answer it was (cache-owner.ts). The reset and the
    // adopt above already recorded it before the request was sent, with any
    // photo clear still owed beside it, which this leaves as it is.
    if (liveUserId) await setMeta(CACHE_USER_META_KEY, liveUserId);
    // Persist the org's enabled modules so the drawer + tab gating can read
    // them synchronously between syncs (and while offline). Always written —
    // even an empty array is meaningful (the consumers treat "no persisted
    // value yet" differently from "explicitly no optional modules").
    //
    // If the set CHANGED since the last sync (e.g. an admin toggled a module on
    // the web control plane), notify the live useEnabledModules() subscribers so
    // the drawer + bottom tabs add/remove the entry IMMEDIATELY — on the next
    // foreground/60s sync, no app restart. Compared as JSON so we only re-render
    // the nav when it actually changed, not on every routine sync.
    const nextModulesJson = JSON.stringify(
      Array.isArray(snap.enabledModules) ? snap.enabledModules : [],
    );
    const prevModulesJson = await getMeta(ENABLED_MODULES_META_KEY);
    await setMeta(ENABLED_MODULES_META_KEY, nextModulesJson);
    modulesChanged = prevModulesJson !== nextModulesJson;

    // Same pattern for the user's EFFECTIVE permissions — drives the drawer's
    // permission-based nav gating. Re-renders the drawer immediately when an
    // admin grants/revokes access (next foreground/60s sync, no restart).
    // Saved only when the server sent a list: an empty list is a member who
    // holds no permission (the server refuses a request whose permissions it
    // cannot read), and a snapshot without one leaves the saved set as it is.
    if (Array.isArray(snap.permissions)) {
      const nextPermsJson = JSON.stringify(snap.permissions);
      const prevPermsJson = await getMeta(EFFECTIVE_PERMISSIONS_META_KEY);
      await setMeta(EFFECTIVE_PERMISSIONS_META_KEY, nextPermsJson);
      permissionsChanged = prevPermsJson !== nextPermsJson;
    }

    // Warehouse scope (same persist+notify pattern) — drives the Items
    // screen's scoped-view banner. Only written when the server actually sent
    // it: an older server omitting the field must not clobber a previously
    // persisted scope (and must never read as "no warehouses assigned").
    if (snap.warehouseScope && typeof snap.warehouseScope.hasAllAccess === 'boolean') {
      const nextScopeJson = JSON.stringify({
        hasAllAccess: snap.warehouseScope.hasAllAccess,
        warehouseNames: Array.isArray(snap.warehouseScope.warehouseNames)
          ? snap.warehouseScope.warehouseNames.filter((n): n is string => typeof n === 'string')
          : [],
      });
      const prevScopeJson = await getMeta(WAREHOUSE_SCOPE_META_KEY);
      await setMeta(WAREHOUSE_SCOPE_META_KEY, nextScopeJson);
      scopeChanged = prevScopeJson !== nextScopeJson;
    }
  });

  if (stale) {
    // The switch, repair or sign-out that wiped the cache, or the account
    // that signed in, gets a fresh pull: syncNow chains one after this sync.
    console.warn(
      '[sync] the cache was wiped, or the account changed, while the snapshot was loading; it was discarded',
    );
    return null;
  }
  if (kitsStillMissing) {
    const n = (kitsStillMissing as string[]).length;
    console.warn(
      `[sync] a full pull did not send ${n} active kit${n === 1 ? '' : 's'} the server lists; it is not asked for again until the list changes`,
    );
  }
  // Notify the live readers only after the new values are committed. Whose
  // cache this is was recorded with them (a screen counts the saved access as
  // the signed-in member's only once it is theirs: use-cache-owner.ts).
  void refreshCacheOwner();
  if (modulesChanged) refreshEnabledModules();
  if (permissionsChanged) refreshEffectivePermissions();
  // A screen whose read of the saved sets failed reads again now, changed or
  // not (it would otherwise stay 'unreadable' until Try again or a remount).
  void rereadFailedEnabledModules();
  void rereadFailedEffectivePermissions();
  if (scopeChanged) refreshWarehouseScope();

  const summary = {
    items: snap.items.length,
    pos: snap.openPOs.length,
    counts: snap.openCycleCounts.length,
    bundles: snap.bundles.length,
  };
  // The answer carried a next page: page one is in (above), and the rest
  // follow, one transaction each, behind this same pull (syncNow's drain waits).
  const firstPage = progress as PullProgress | null;
  if (firstPage === null) return summary;
  return continuePagedPull(db, firstPage, serializeProgress(firstPage), moved, summary);
}

type Db = Awaited<ReturnType<typeof getDb>>;
type PullSummary = { items: number; pos: number; counts: number; bundles: number };

/** An empty record reads as none (db.ts has no delete helper the pull can use). */
async function dropPullProgress(db: Db, moved: () => boolean): Promise<void> {
  await withDbTransaction(db, async () => {
    if (moved()) return;
    await setMeta(PULL_PROGRESS_META_KEY, '');
  });
}

async function clearFullPullOwed(): Promise<void> {
  if (((await getMeta(FULL_PULL_OWED_META_KEY)) ?? '') !== '') {
    await setMeta(FULL_PULL_OWED_META_KEY, '');
  }
}

/** Upsert a page's items under the pull's stamp; false when the pull has moved (stop). */
async function writeItems(
  db: Db,
  items: SnapshotResponse['items'],
  stamp: number,
  moved: () => boolean,
): Promise<boolean> {
  for (const i of items) {
    if (moved()) return false;
    await db.runAsync(
      `insert or replace into items
       (id, sku, name, barcode, quantity_on_hand, unit_cost,
        warehouse_id, item_type, last_synced_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        i.id,
        i.sku,
        i.name,
        i.barcode ?? null,
        i.quantityOnHand,
        i.unitCost,
        i.warehouseId,
        i.itemType,
        stamp,
      ],
    );
  }
  return true;
}

/**
 * What a FULL pull deletes once every row it returned is in: the items, and
 * the kits when the answer allowed it, that carry an older stamp, and the rows
 * an adopted cache marked that the pull did not return. False when the pull
 * has moved (stop). Run by the one-answer pull, and by the last page of a
 * pull of several: never before.
 */
async function fullPullEndSteps(
  db: Db,
  stamp: number,
  sweepBundles: boolean,
  userId: string | null,
  moved: () => boolean,
): Promise<boolean> {
  // items are fetched with fetchAllRows server-side (paged past the
  // PostgREST 1000-row cap), so an items payload is never truncated.
  await db.runAsync(STALE_ITEMS_SWEEP_SQL, [stamp]);
  if (sweepBundles) {
    await db.runAsync(STALE_BUNDLE_COMPONENTS_SWEEP_SQL, [stamp]);
    await db.runAsync(STALE_BUNDLES_SWEEP_SQL, [stamp]);
  }
  // A cache adopted with no owner recorded: of the rows it found, only
  // what this pull returned (stamped again above) and the counts this
  // account still has an unsent entry for stay, whatever the guards above
  // kept (see "Unconfirmed rows"). No-ops on a cache no adopt marked.
  if (moved()) return false;
  await db.runAsync(UNCONFIRMED_PO_LINES_DELETE_SQL);
  await db.runAsync(UNCONFIRMED_POS_DELETE_SQL);
  await db.runAsync(UNCONFIRMED_COUNT_LINES_DELETE_SQL, [userId]);
  await db.runAsync(UNCONFIRMED_COUNTS_DELETE_SQL, [userId]);
  await db.runAsync(UNCONFIRMED_BUNDLE_COMPONENTS_DELETE_SQL);
  await db.runAsync(UNCONFIRMED_BUNDLES_DELETE_SQL);
  return true;
}

/**
 * Pages two and after of a paged pull, from the record: each its own
 * transaction, its items written with the pull's stamp and the record moved on.
 * The last page's transaction runs the end steps of its kind (a full pull's
 * sweep and unconfirmed-row deletes), writes the cursor (page one's
 * serverTime) and empties the record. Nothing destructive and no cursor write
 * happens before it, so a pull that stops leaves the old cache plus fresher
 * rows, and the record for the next pull to continue (snapshot-paging.ts).
 *
 * Stops, leaving the record: a page that fails or times out (a 429 included),
 * a workspace or account that is not the record's, the cursor or the record
 * changed under it. Stops and drops it: an answer that is not a later page.
 * A wipe or an account change (moved) stops it as it stops any pull; the wipe
 * clears the record (db.ts).
 *
 * Returns the pull's summary, or null as pullSnapshot does when it did not finish.
 */
async function continuePagedPull(
  db: Db,
  start: PullProgress,
  startRaw: string,
  moved: () => boolean,
  base?: PullSummary,
): Promise<PullSummary | null> {
  let rec = start;
  let raw = startRaw;
  const full = rec.mode === 'full';
  for (;;) {
    if (moved()) return discardedByWipe();
    // The same account and workspace as page one, or this is not its pull.
    const live = await liveOutboxScope();
    // The holds of the top of pullSnapshot, again: a pull of many pages
    // runs for a long time. No request, no write, the record stays; the
    // next pull's holds decide.
    if (live.stepUpOwed) return null;
    if (setUpHoldIn(live.userId)) return null;
    if (!sameAccountAndWorkspace(rec, live)) {
      console.warn('[sync] the account or workspace changed between snapshot pages; the pull was left for the next one');
      return null;
    }
    let page: SnapshotResponse;
    try {
      page = await api<SnapshotResponse>(snapshotPath(rec.since, rec.afterId), {
        ...(rec.userId ? { asUserId: rec.userId } : {}),
        ...(rec.orgId ? { orgId: rec.orgId } : {}),
      });
      noteSnapshotForAdjustIds(page);
      adjustSendGate.serverAnswered();
    } catch (e) {
      if (wasAnswered(e)) adjustSendGate.serverAnswered();
      else adjustSendGate.noAnswer();
      console.warn('[sync] snapshot page failed', e);
      return null;
    }
    const verdict = readLaterPage(page, rec.afterId);
    if (verdict.kind === 'not-a-page') {
      // An older server answering the whole snapshot again, or an answer
      // out of order: nothing of it is applied, the record goes, and the
      // next tick starts clean.
      console.warn('[sync] a snapshot page was not the next page; the pull was dropped');
      await dropPullProgress(db, moved);
      return null;
    }
    const last = verdict.next === null;
    const next: PullProgress = last
      ? rec
      : { ...rec, afterId: verdict.next as string, stored: rec.stored + page.items.length };
    let applied = false;
    await withDbTransaction(db, async () => {
      if (moved()) return;
      // The record this pull is continuing is still there, and for a delta
      // the cursor it asked from has not moved: a wipe clears both.
      if ((await getMeta(PULL_PROGRESS_META_KEY)) !== raw) return;
      if (rec.mode === 'delta' && (await getMeta('last_synced_at')) !== rec.since) return;
      if (!(await writeItems(db, page.items, rec.stamp, moved))) return;
      if (page.removedCut === true && rec.mode === 'delta') {
        await setMeta(FULL_PULL_OWED_META_KEY, '1');
      }
      if (!last) {
        if (moved()) return;
        await setMeta(PULL_PROGRESS_META_KEY, serializeProgress(next));
        applied = true;
        return;
      }
      if (full && !(await fullPullEndSteps(db, rec.stamp, rec.sweepBundles, rec.userId, moved))) {
        return;
      }
      if (moved()) return;
      await setMeta('last_synced_at', rec.t0);
      if (full) await clearFullPullOwed();
      await setMeta(PULL_PROGRESS_META_KEY, '');
      applied = true;
    });
    if (!applied) return moved() ? discardedByWipe() : null;
    if (last) {
      return {
        items: rec.stored + page.items.length,
        pos: base?.pos ?? 0,
        counts: base?.counts ?? 0,
        bundles: base?.bundles ?? 0,
      };
    }
    rec = next;
    raw = serializeProgress(next);
  }
}

function discardedByWipe(): null {
  // The switch, repair or sign-out that wiped the cache, or the account
  // that signed in, gets a fresh pull: syncNow chains one after this sync.
  console.warn(
    '[sync] the cache was wiped, or the account changed, while the snapshot was loading; it was discarded',
  );
  return null;
}

export async function drainQueue(): Promise<{
  ok: number;
  failed: number;
  rejected: number;
}> {
  if (!(await isOnline())) return { ok: 0, failed: 0, rejected: 0 };

  const pending = await listPending();
  let ok = 0;
  let failed = 0;
  let rejected = 0;
  // The organizations and accounts whose queued adjustment the server refused
  // before any write in this pass (adjust-outbox.ts): their later adjustments
  // wait for the next pass, where the refused one goes first again, so they
  // still land in the order they were made.
  const heldScopes = new Set<string>();
  const scopeOf = (d: { orgId: string; userId: string }) => JSON.stringify([d.orgId, d.userId]);

  for (const action of pending) {
    // record_count rows are owned by the cycle-count sync engine
    // (cycle-count-sync.ts). Skipping them here prevents the two
    // workers from racing to push the same edit to Supabase twice.
    if (action.kind === 'record_count') continue;

    // WHOSE row, decided now, for THIS row (outbox-scope.ts): the session can
    // end or change between two rows of one drain (a sign-out, "Use password
    // instead", a revoked session, a workspace switch). A row queued by
    // another account, any row with nobody signed in, any row while the
    // session still owes its authenticator code, and a row with no workspace
    // of its own while this account's is not saved yet, is HELD: skipped and
    // left exactly as it is, neither failed nor rejected.
    const decision = outboxSendDecision(action, await liveOutboxScope());
    if (!decision.send) {
      // Held while its workspace owes authenticator set-up: the inputs are
      // read again from time to time, which is what lets it go.
      if (decision.reason === 'set-up-owed') requestSetUpInputsRead();
      // Its workspace no longer lists this account (docket B170 N7): never
      // sent. Held, left as it is, until a second answer ten minutes on
      // confirms the removal (a read is asked for once it is due); then
      // parked with the sentence that is true for it, or left as it is until
      // that can be told (removed-workspace-parking.ts).
      if (decision.reason === 'workspace-removed') {
        if (!decision.park) {
          if (removalRecheckDue(decision.userId, decision.orgId)) requestSetUpInputsRead();
          continue;
        }
        const parked = removedWorkspaceParkedMessage(action, decision.userId);
        if (parked !== null) {
          await markRejected(action.id, parked);
          forgetRowRefusal(action.idempotencyKey);
          rejected += 1;
        }
      }
      continue;
    }

    // A row whose 403 was kept for the authenticator check this run is sent
    // again only once its backoff has passed (drain-failure.ts keptRowDue).
    // A waiting adjustment holds its scope's later ones, so they keep order.
    if (
      keptRefusalNoted(decision.userId, decision.orgId, action.idempotencyKey) &&
      !keptRowDue(action.attempts, action.lastAttemptAt, Date.now())
    ) {
      if (action.kind === ADJUST_STOCK_KIND) heldScopes.add(scopeOf(decision));
      continue;
    }

    // A stock adjustment cannot be retried once it has left the phone
    // (adjust-outbox.ts), so it is handed off only while the link is known to
    // work: the server answered this phone since its last lost answer (the
    // gate; the pull that opens each pass is the probe), and the phone still
    // reports a connection NOW, re-read per row as the cycle-count drain does.
    // Otherwise the row is left exactly as it is, never handed off, and the
    // next pass sends it. Without this, one dropped connection parked every
    // adjustment behind it as "Not confirmed" although none reached the server.
    // So is a row whose organization and account had an adjustment refused
    // before any write earlier in this pass: it must not land before that one.
    if (action.kind === ADJUST_STOCK_KIND) {
      if (heldScopes.has(scopeOf(decision))) continue;
      // Answered 429 last time (N56): sent again only after its backoff, and
      // its scope's later adjustments wait behind it, so they keep order.
      if (
        adjustRateLimitedNoted(action.idempotencyKey) &&
        !keptRowDue(action.attempts, action.lastAttemptAt, Date.now())
      ) {
        heldScopes.add(scopeOf(decision));
        continue;
      }
      if (!adjustSendGate.canSend()) continue;
      if (!(await isOnline())) {
        adjustSendGate.noAnswer();
        continue;
      }
    }

    // F11-5 (adjust-operation.ts): how THIS adjustment is sent. A row never
    // handed off goes with its own key as an operation id when the server said
    // it accepts ids; a row whose outcome is unknown asks the server first.
    // Everything else is today's request under today's rules.
    let plan: AdjustSendPlan | null = null;
    if (action.kind === ADJUST_STOCK_KIND) {
      plan = planAdjustSend(
        {
          status: action.status,
          createdAt: action.createdAt,
          idempotencyKey: action.idempotencyKey,
          sendsOpen: action.sendsOpen,
          payload: action.payload,
        },
        { accepts: serverAcceptsAdjustIds(), now: Date.now() },
      );
      if (plan.kind === 'park') {
        // Never sent (again): it may have been applied, so it is listed as
        // not confirmed, with the reason it was not sent.
        await markRejected(
          action.id,
          plan.why === 'too-old'
            ? tooOldQueuedAdjustMessage(action.payload)
            : plan.why === 'changed'
              ? changedQueuedAdjustMessage(action.payload)
              : unconfirmedQueuedAdjustMessage(action.payload),
        );
        forgetRowRefusal(action.idempotencyKey);
        forgetAdjustRetryMarks(action.idempotencyKey);
        forgetLostAnswers(action.idempotencyKey);
        rejected += 1;
        continue;
      }
      if (plan.kind === 'wait') {
        // No snapshot answer of this run has said whether the server honours
        // ids (the pull got an error, not its answer): the row is left as it
        // is, and its scope's later adjustments wait behind it.
        heldScopes.add(scopeOf(decision));
        continue;
      }
      if (plan.kind === 'status-first') {
        // The outcome of an earlier send is unknown. Wait out the backoff of
        // the last lost answer, then ask the server whether the id was applied.
        if (!lostAnswerDue(action.idempotencyKey, Date.now())) {
          heldScopes.add(scopeOf(decision));
          continue;
        }
        if (restartPaused) break;
        let answer: ReturnType<typeof readStatusAnswer>;
        try {
          const res = await api(`/api/v1/stock-operations/quick-adjust/${plan.operationId}`, {
            orgId: decision.orgId,
            asUserId: decision.userId,
          });
          answer = readStatusAnswer(res, decision.orgId);
        } catch (e) {
          // The account changed at that moment: nothing was asked, nothing counted.
          if (e instanceof OutboxSessionChangedError) continue;
          answer = readStatusFailure(e);
        }
        if (answer === 'applied') {
          // It was applied: the row is done. The next pull brings the item's
          // new total (the answer carries none).
          await markOk(action.id);
          forgetRowRefusal(action.idempotencyKey);
          forgetAdjustRetryMarks(action.idempotencyKey);
          forgetLostAnswers(action.idempotencyKey);
          ok += 1;
          continue;
        }
        if (answer !== 'none') {
          // No answer to the question: the row stays as it is, and is asked
          // about again after a backoff. A 429 is not a lost answer.
          if (answer === 'unavailable') {
            const n = noteLostAnswer(action.idempotencyKey, Date.now());
            if (adjustLostAnswersExhausted(n)) {
              await markRejected(action.id, lostAnswersQueuedAdjustMessage(action.payload));
              forgetRowRefusal(action.idempotencyKey);
              forgetAdjustRetryMarks(action.idempotencyKey);
              forgetLostAnswers(action.idempotencyKey);
              rejected += 1;
              continue;
            }
          }
          heldScopes.add(scopeOf(decision));
          failed += 1;
          continue;
        }
        // Not recorded. At the cap of lost answers the question has now been
        // asked once more and the row is parked rather than sent again.
        if (adjustLostAnswersExhausted(lostAnswerCount(action.idempotencyKey))) {
          await markRejected(action.id, lostAnswersQueuedAdjustMessage(action.payload));
          forgetRowRefusal(action.idempotencyKey);
          forgetAdjustRetryMarks(action.idempotencyKey);
          forgetLostAnswers(action.idempotencyKey);
          rejected += 1;
          continue;
        }
        // Otherwise: send it again with the SAME id. The server answers
        // replayed if it committed in the meantime, and holds a second send of
        // the same id while the first is still being written.
        plan = { kind: 'keyed', operationId: plan.operationId, first: false, request: '' };
      }
    }
    const keyedPlan = plan?.kind === 'keyed' ? plan : null;
    // A row that already left once with this id: its outcome is unknown until
    // an answer says otherwise, so it stays 'sending' (never 'failed') through
    // every answer that proves nothing.
    const outcomeUnknown = keyedPlan !== null && action.status === 'sending';
    // What markSending writes into the row with the hand-off (queue.ts).
    const sendMark: { mark?: { keyed: { operationId: string; request: string } } | { strip: true } } =
      keyedPlan?.first
        ? { mark: { keyed: { operationId: keyedPlan.operationId, request: keyedPlan.request } } }
        : plan?.kind === 'unkeyed' && plan.strip
          ? { mark: { strip: true } }
          : {};

    // Restart now is waiting to restart the app into an update
    // (pauseSyncForRestart): this row and the rest stay queued, untouched,
    // for the next drain. A restart cuts a send in flight.
    if (restartPaused) break;
    // Stamps a legacy row with this account, so it is never sent as another.
    await markSending(action.id, { orgId: decision.orgId, userId: decision.userId, ...sendMark });
    // When api() handed this row's request to fetch (null: not yet). Before
    // that moment nothing can have reached the server; an adjust_stock row's
    // failure is judged on it (adjust-outbox.ts), since its route cannot dedupe
    // a replay, and its "may still land" window starts there.
    let handedOffAt: number | null = null;
    try {
      const answer = await sendOne(
        action.kind,
        action.idempotencyKey,
        action.payload,
        { orgId: decision.orgId, asUserId: decision.userId },
        () => {
          handedOffAt = Date.now();
        },
        keyedPlan?.operationId ?? null,
      );
      // Written once, either way. An answer that does not echo the id is a
      // server that does not honour ids: none is sent again this run.
      if (keyedPlan && readPostAnswer(answer, keyedPlan.operationId) === 'not-honoured') {
        noteServerIgnoredAdjustId();
      }
      await markOk(action.id);
      // Out of the queue: its kept-refusal mark goes with it.
      forgetRowRefusal(action.idempotencyKey);
      forgetAdjustRetryMarks(action.idempotencyKey);
      forgetLostAnswers(action.idempotencyKey);
      ok += 1;
    } catch (e) {
      // The account changed between the decision above and the moment api()
      // read the bearer: nothing left the device. Back in the queue, untouched.
      if (e instanceof OutboxSessionChangedError) {
        // A row whose outcome is unknown stays 'sending': markHeld would put it
        // back as an ordinary pending row.
        if (!outcomeUnknown) await markHeld(action.id, true);
        continue;
      }
      const msg = e instanceof Error ? e.message : String(e);
      // Answered with a refusal: recorded on the row as a send that changed
      // nothing, so its parked words may say so (parked-access-words.ts).
      const refused = answeredWithRefusal(e);
      // AT MOST ONCE. Retried only when provably not written (never handed
      // off, answered before the route could write, or refused before any
      // write by the server's own mark); parked, never re-sent, when it may
      // have been; each parked row names the item and the change, so the
      // operator knows what to check.
      if (action.kind === ADJUST_STOCK_KIND) {
        const verdict = adjustVerdictFor(keyedPlan !== null, e, {
          accountDisabled: getAccountDisabled(),
          handedOff: handedOffAt !== null,
          setUp: setUpAnswerAfterRefusal(decision.userId, decision.orgId, action.idempotencyKey),
        });
        // A keyed row's answer that proves nothing about an earlier send leaves
        // the row 'sending' (outcomeUnknown above): no markFailed.
        const keepSending = async () => {
          if (!outcomeUnknown) await markFailed(action.id, msg, refused);
        };
        // The retry cap (adjust-outbox.ts, N28, N56): refusals before any
        // write, counted IN A ROW for this row only. A 429 is never counted: it
        // waits out a backoff above, and holds its scope's later adjustments in
        // this pass too. Any other answer ends the run of either kind.
        let gaveUp = false;
        if (verdict === 'refused-before-write') {
          dropAdjustRateLimited(action.idempotencyKey);
          gaveUp = adjustRetriesExhausted(noteRefusedBeforeWrite(action.idempotencyKey));
          if (gaveUp) forgetAdjustRetryMarks(action.idempotencyKey);
        } else {
          forgetAdjustRetryMarks(action.idempotencyKey);
          if (verdict === 'failed' && isRateLimitedAnswer(e)) {
            noteAdjustRateLimited(action.idempotencyKey);
            heldScopes.add(scopeOf(decision));
          }
        }
        if (gaveUp) {
          // Settle this send's record first, as a retried one is, then park.
          await keepSending();
          // "Nothing was changed" is true only of a row never sent before.
          await markRejected(
            action.id,
            outcomeUnknown
              ? lostAnswersQueuedAdjustMessage(action.payload)
              : gaveUpQueuedAdjustMessage(action.payload),
          );
          forgetRowRefusal(action.idempotencyKey);
          forgetLostAnswers(action.idempotencyKey);
          rejected += 1;
        } else if (verdict === 'conflict') {
          // The id belongs to another change on the server: nothing was
          // written by this send, and it is never sent again.
          await markRejected(action.id, conflictQueuedAdjustMessage(action.payload));
          forgetRowRefusal(action.idempotencyKey);
          forgetLostAnswers(action.idempotencyKey);
          rejected += 1;
        } else if (verdict === 'unknown') {
          // Keyed, handed off, and no answer that proves either way. NOT
          // parked: the row stays 'sending' with its id, the link is probed
          // by the next pull, and then the status route is asked.
          adjustSendGate.noAnswer();
          const itemId = typeof action.payload.itemId === 'string' ? action.payload.itemId : '';
          if (itemId) unconfirmedStock.recordUnconfirmed(itemId, handedOffAt ?? Date.now());
          noteLostAnswer(action.idempotencyKey, Date.now());
          heldScopes.add(scopeOf(decision));
          failed += 1;
        } else if (verdict === 'failed') {
          // Provably not written (a 401 on a live account, a framework 404, a
          // send that never left the phone, a 429): this scope's later
          // adjustments wait for the next pass, where this one goes first
          // again, so they keep the order they were made in (N61).
          heldScopes.add(scopeOf(decision));
          await keepSending();
          failed += 1;
        } else if (verdict === 'held-for-set-up') {
          // Refused at the permission check, before any write: kept for the
          // authenticator check (drain-failure.ts), and this scope's later
          // adjustments wait behind it, as below.
          // A keyed row too, even one left 'sending': the route looks the id up
          // BEFORE its permission check, so this refusal proves the id is not
          // recorded, and the row is provably not written.
          noteKeptRefusal(decision.userId, decision.orgId, action.idempotencyKey);
          heldScopes.add(scopeOf(decision));
          await markFailed(action.id, msg, refused);
          failed += 1;
        } else if (verdict === 'refused-before-write') {
          // The server could not check this account's access here and refused
          // before doing anything: nothing to label, and it did answer, so the
          // send gate stays open. The row stays queued, and this scope's later
          // adjustments wait for the next pass.
          heldScopes.add(scopeOf(decision));
          await keepSending();
          failed += 1;
        } else if (verdict === 'unconfirmed') {
          // The link just lost an answer: no further adjustment is handed off
          // until the server answers this phone again (the next pass's pull).
          adjustSendGate.noAnswer();
          // The write may still be committing (the server keeps going after
          // api() stops waiting), so the item's ON HAND is labelled "Not
          // confirmed" until it can no longer land. Recorded BEFORE the row
          // leaves the outbox: the item screen re-reads the item the moment it
          // does, and that read must not stand as the confirmed total.
          const itemId = typeof action.payload.itemId === 'string' ? action.payload.itemId : '';
          if (itemId) unconfirmedStock.recordUnconfirmed(itemId, handedOffAt ?? Date.now());
          await markRejected(action.id, unconfirmedQueuedAdjustMessage(action.payload));
          forgetRowRefusal(action.idempotencyKey);
          rejected += 1;
        } else {
          await markRejected(
            action.id,
            refusedQueuedAdjustMessage(action.payload, queuedAdjustRefusalReason(e, msg)),
          );
          forgetRowRefusal(action.idempotencyKey);
          forgetLostAnswers(action.idempotencyKey);
          rejected += 1;
        }
        continue;
      }
      // A definitive refusal is terminal (drain-failure.ts), a 403 only on
      // evidence that it is not about the authenticator; 5xx /
      // network errors stay in 'failed' and are re-read next tick, and a 401
      // is terminal only on a known-disabled account.
      const outcome = classifyDrainFailure(e, {
        accountDisabled: getAccountDisabled(),
        setUp: setUpAnswerAfterRefusal(decision.userId, decision.orgId, action.idempotencyKey),
      });
      if (outcome === 'rejected') {
        await markRejected(action.id, msg);
        forgetRowRefusal(action.idempotencyKey);
        rejected += 1;
      } else {
        // A 403 kept for that check: noted, and the inputs read again.
        if (keptForSetUpCheck(e)) {
          noteKeptRefusal(decision.userId, decision.orgId, action.idempotencyKey);
        }
        await markFailed(action.id, msg, refused);
        failed += 1;
      }
    }
  }
  return { ok, failed, rejected };
}

/**
 * Every queued send goes out under its row's organization and account. The
 * organization is never empty (outboxSendDecision), so api() always sends it
 * as X-Organization-Id: a queued change never reaches the server without its
 * workspace.
 */
interface OutboxSendScope {
  orgId: string;
  asUserId: string;
}

async function sendOne(
  kind: string,
  idempotencyKey: string,
  payload: Record<string, unknown>,
  scope: OutboxSendScope,
  /** Called by api() as the request is handed to fetch (adjust_stock only). */
  onSend: () => void,
  /** adjust_stock only: the operation id to send with the request (adjust-operation.ts). */
  operationId: string | null = null,
): Promise<unknown> {
  switch (kind) {
    case 'receive_po_line': {
      const poId = String(payload.poId ?? '');
      if (!poId) throw new Error('receive_po_line: missing poId');
      await api(`/api/v1/po/${poId}/receive-line`, {
        method: 'POST',
        body: { ...payload, idempotencyKey },
        ...scope,
      });
      return;
    }
    // There is deliberately NO 'record_count' case here. drainQueue skips
    // those rows (see the `continue` above) so this branch was unreachable —
    // and it had already DRIFTED from the live sender, CycleCountSyncEngine's
    // sendRecordCount in cycle-count-sync.ts, which coerces countedQuantity,
    // refuses a non-finite or negative value and passes an AbortSignal. This
    // copy did none of that. Two copies of one send, one of them dead, is how
    // a future fix (an idempotency key, a client counted_at) lands in the copy
    // nobody runs — recurring pattern #26. A record_count row reaching sendOne
    // now hits `default:` and is marked failed, loudly, instead of taking a
    // second, weaker path to the server.
    case 'distribute_bundle': {
      const bundleId = String(payload.bundleId ?? '');
      if (!bundleId) throw new Error('distribute_bundle: missing bundleId');
      // The row's key is the same one the screen sent on its direct attempt
      // (0347), so the server returns the original distribution if that
      // attempt actually committed instead of drawing components again.
      await api(`/api/v1/bundles/${bundleId}/distribute`, {
        method: 'POST',
        body: { ...payload, idempotencyKey },
        ...scope,
      });
      return;
    }
    case 'adjust_stock': {
      // Queued by the item screen ONLY when the phone had no connection at the
      // tap (item-adjust.ts), so the first send is this one. The same route and
      // body as an online tap: permission and MFA gate, warehouse scope, audit
      // row, rack/Unplaced for an add, draw mode 'any' for a removal. No
      // idempotency key is sent: the route has none, which is why drainQueue
      // judges this kind's failures by adjust-outbox.ts (at most once).
      // parseQueuedAdjust throws before the hand-off on a malformed row.
      const { itemId, body } = parseQueuedAdjust(payload);
      // Encoded: the id comes from the device's own SQLite, and a path segment
      // is all it may ever be.
      return api(`/api/v1/items/${encodeURIComponent(itemId)}/adjust`, {
        method: 'POST',
        // The id is added only when the plan keyed this send; without one the
        // body is today's, byte for byte.
        body: operationId === null ? body : { ...body, operationId },
        ...scope,
        onSend,
      });
    }
    case 'size_count_event': {
      // RETIRED 2026-08-24 with the mobile size-count screens. Kept as a
      // DRAIN-ONLY path: nothing enqueues this kind any more, but rows
      // already in an operator's outbox must still reach the server. The
      // /api/v1/size-counts endpoints remain live for exactly this.
      //
      // Two payload shapes share this kind:
      //   single — one tapped/detected garment = one event (legacy shape;
      //            the outbox row's own key IS the event key)
      //   batch  — `events: [...]`, each event carrying its OWN
      //            idempotencyKey, all enqueued as ONE outbox row.
      // The batch shape exists because a commit that enqueued one row per
      // size could PARTIALLY fail, and every repair of that (retrying with
      // fresh keys, retrying with stable keys) was proven by review to either
      // double-count or silently drop grown quantities. One row is atomic:
      // it either entered the outbox whole or not at all, a replay of the row
      // replays identical per-event keys, and the server dedups per event.
      const sessionId = String(payload.sessionId ?? '');
      if (!sessionId) throw new Error('size_count_event: missing sessionId');
      const batch = Array.isArray(payload.events) ? payload.events : null;
      const events = batch ?? [(() => {
        const { sessionId: _drop, ...event } = payload;
        void _drop;
        return { ...event, idempotencyKey };
      })()];
      await api(`/api/v1/size-counts/${sessionId}/events`, {
        method: 'POST',
        body: { events },
        ...scope,
      });
      return;
    }
    case 'create_book':
    case 'upload_image': {
      throw new Error(`${kind} queueing not yet wired`);
    }
    default:
      throw new Error(`unknown action kind: ${kind}`);
  }
}

/**
 * Single-flight guard. `syncNow` is fired from several lifecycle hooks
 * (app open, foreground event, 60s timer) which used to overlap and
 * race two `db.withTransactionAsync` calls on the same SQLite
 * connection — yielding the noisy `cannot start a transaction within
 * a transaction` and `cannot rollback - no transaction is active`
 * errors. We coalesce concurrent callers onto the in-flight promise so
 * only one sync runs at a time.
 */
let inFlightSync: Promise<void> | null = null;
/** A pull asked for while another sync was running (see syncNow). */
let forcedAfterInFlight: Promise<void> | null = null;
/** A sync asked for to start after the running one (see syncAfterRunning). */
let afterInFlight: Promise<void> | null = null;
/** The cache generation the in-flight sync started under. */
let inFlightGeneration = 0;
/** The account epoch the in-flight sync started under (account-epoch.ts). */
let inFlightEpoch = 0;
/** Restart now is waiting (pauseSyncForRestart): no sync starts, no row is sent. */
let restartPaused = false;

/**
 * Restart now (the phone update pop-up, B44) is about to restart the app: a
 * restart cancels every request in flight, so no new sync starts and the
 * drain stops before its next row. Returns the resume, for a restart that
 * did not happen.
 */
export function pauseSyncForRestart(): () => void {
  restartPaused = true;
  return () => {
    restartPaused = false;
  };
}

/**
 * Resolves once the sync running now, and any sync queued behind it (a forced
 * pull, or syncAfterRunning), have ended.
 */
export async function whenSyncSettled(): Promise<void> {
  while (inFlightSync || forcedAfterInFlight || afterInFlight) {
    try {
      await (forcedAfterInFlight ?? afterInFlight ?? inFlightSync);
    } catch {
      // syncNow never rejects; a settle must not either.
    }
  }
}

/**
 * Run pull then push. Called on app open + foreground + a 60s timer.
 * Catches all errors so a failed sync never crashes the app shell.
 *
 * @param force Passed through to `pullSnapshot` — forces a full (no-`?since`)
 *   pull. Used on an org switch after the local cache has been wiped.
 */
export async function syncNow(force = false): Promise<void> {
  // A restart into an update is waiting: the next start of the app syncs.
  if (restartPaused) return;
  if (inFlightSync) {
    // Join a running sync only when it started against the current cache and
    // for the account signed in now. A forced pull (a workspace switch or
    // repair), or any sync after a wipe (a sign-out, then the next sign-in's
    // first sync), would otherwise join a pull that discards itself and leave
    // the cache empty until the next timer. Run a full pull once the running
    // one finishes instead.
    //
    // And the next account's first sync after a session that ended WITHOUT a
    // wipe (B18 final review of d973727f6): no generation moves then, and the
    // next account signing in to the same workspace runs no repair, so it
    // joined the previous account's pull, still out. That pull's answer was
    // written and recorded as the previous account's, and this account's
    // reset (cache-owner.ts) waited for the next 60 s tick or foreground while
    // it read the previous account's rows and photos. Run after it instead:
    // that pull discards its answer once the account changed (pullSnapshot),
    // and this one resets as soon as the previous one has settled.
    if (
      !force &&
      currentCacheGeneration() === inFlightGeneration &&
      accountEpoch() === inFlightEpoch
    ) {
      // Joined: that sync asks for the badge's count when it ends, which
      // covers this call too, so a join asks for nothing more.
      return inFlightSync;
    }
    forcedAfterInFlight ??= inFlightSync.then(() => {
      forcedAfterInFlight = null;
      return syncNow(true);
    });
    return forcedAfterInFlight;
  }
  // A sync starts: the header badge counts the outbox again now
  // (sync-badge.ts). Syncs start when an account signs in, comes back to the
  // foreground or has just queued a change, and the badge must not keep
  // saying "All synced" from counts read before that. Again when this sync
  // ends, below. (An account change also asks for it at once:
  // cycle-count-sync.ts clears the counts then.)
  requestSyncBadgeRecount();
  inFlightGeneration = currentCacheGeneration();
  inFlightEpoch = accountEpoch();
  inFlightSync = (async () => {
    try {
      await pullSnapshot(force);
      await drainQueue();
    } catch (e) {
      console.warn('[sync] syncNow failed', e);
    } finally {
      inFlightSync = null;
      // The drain sent, kept or parked rows: the badge counts them again.
      requestSyncBadgeRecount();
    }
  })();
  return inFlightSync;
}

/**
 * A sync (pull, then drain) that STARTS after this call. syncNow() joins a
 * sync already running, and that sync's drain may already have passed a row
 * the caller has just made sendable: a row with no workspace of its own, held
 * until its account's workspace is saved (outbox-scope.ts
 * 'workspace-loading'). The workspace load calls this once it has saved
 * that workspace, so the row goes at once rather than at the next 60 s tick.
 * A load that also clears the cache asks instead for the forced full pull it
 * needs anyway, which also starts after a sync running and drains after its
 * pull (use-workspace.ts). Joins a sync already asked for behind the running
 * one.
 */
export function syncAfterRunning(): Promise<void> {
  if (!inFlightSync) return syncNow();
  afterInFlight ??= inFlightSync.then(() => {
    afterInFlight = null;
    return syncNow();
  });
  return afterInFlight;
}
