import { clearCountPayload } from './cycle-count-clear';
import {
  CACHED_CYCLE_COUNTS_FOR_ACCOUNT_LIST_SQL,
  CACHED_CYCLE_COUNTS_LIST_SQL,
  COUNT_STORED_FOR_ACCOUNT_SQL,
  CYCLE_COUNT_CACHE_HEADER_SQL,
  UNCONFIRMED_LINES_RELEASE_ONE_COUNT_SQL,
} from './cycle-count-snapshot-sql';
import { currentCacheGeneration, getCacheOwner, getDb, queuedWrite, withDbTransaction } from './db';
import { HELD_FOR_OTHER_SQL, OWNED_BY_USER_SQL, REPLACED_BY_LATER_COUNT } from './outbox-scope';
import { markRejectedWithin } from './queue';
import { liveOutboxScope, outboxWriteScope } from './session-scope';

/**
 * Offline cycle-count cache + outbox helpers.
 *
 * Reads/writes go through SQLite first; the sync engine drains the
 * outbox table (pending_actions, kind='record_count') back to the
 * server when network is up.
 *
 * Conflict policy:
 *   - Server wins for lines the user hasn't touched locally.
 *     `cacheCycleCount` only overwrites a line when local_dirty=0.
 *   - Local wins for lines the user has touched. The dirty flag
 *     stays set until the matching outbox row succeeds (`outboxAck`).
 */

export interface CachedCycleCountHeader {
  id: string;
  organizationId: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  status: string;
  startedAt: string;
  postedAt: string | null;
  /** Manager-set assignee (null = unassigned). Drives the read-only gate so a
   *  non-assignee sees the count read-only, mirroring the server 0282 lock.
   *  Optional for back-compat with cache entries written before this field. */
  assignedTo?: string | null;
  /** Permanent reference number (server 0358), shown as CC-000042. Null on a
   *  row cached before the number reached this device: show "Reference
   *  unavailable", never a made-up reference. */
  countNumber?: number | null;
  /** The count's notes, when known (offline search looks at them). */
  notes?: string | null;
  /** The count's exact line total when the snapshot cut its list (lines-cut.ts);
   *  null for a whole list. The phone may hold fewer lines than this. */
  linesTotal?: number | null;
  cachedAt: number;
}

export interface CachedCycleCountLine {
  id: string;
  cycleCountId: string;
  itemId: string;
  itemName: string;
  itemSku: string;
  itemBarcode: string | null;
  /** WHICH VARIANT this line is: "Size 10", "#12 · Size XL". Null for every
   *  item in a non-sports org, and on rows cached before this column existed
   *  — they re-cache on the next online open of the count. */
  itemVariantLabel: string | null;
  expected: number;
  counted: number | null;
  updatedAt: string | null;
  localDirty: boolean;
  /** When the server's count of this line was physically taken, for a count
   *  synced from an offline phone (server 0369); null for an online record
   *  and on rows cached before this column existed. */
  offlineCapturedAt: string | null;
}

export interface CycleCountSnapshot {
  header: CachedCycleCountHeader;
  lines: CachedCycleCountLine[];
}

/**
 * The cache and the account a count fetch is made for, noted BEFORE it is
 * sent (app/cycle-count/[id].tsx), as the snapshot pull notes its own
 * (sync.ts generationAtRequest). See cacheCycleCount.
 */
export interface CacheWriteScope {
  /** db.ts currentCacheGeneration(): it moves when a wipe is asked for. */
  generation: number;
  /** The account whose session is stored on the device (session-scope.ts). */
  userId: string | null;
}

/** Note the cache generation, then the account, before a fetch is sent. */
export async function cacheWriteScope(): Promise<CacheWriteScope> {
  const generation = currentCacheGeneration();
  const { userId } = await liveOutboxScope();
  return { generation, userId };
}

/**
 * Upsert a cycle count + lines into the local cache. Lines that are
 * locally dirty are NOT overwritten — those carry the user's pending
 * edit until the sync engine flushes it.
 *
 * ONLY INTO THE CACHE AND FOR THE ACCOUNT IT WAS FETCHED FOR (B18 reviews,
 * 2026-10-25). The count screen stores what it just fetched, and the fetch
 * can finish after a sign-out's wipe (the count is then written with no owner
 * recorded, for whoever signs in next), after a workspace switch's (the
 * workspace left's count is then cached under the new one), or after a
 * session that ended without a wipe and another account's sign-in. So the
 * write is discarded, and false returned, when the cache generation moved
 * since `fetchedUnder` was noted (a wipe was asked for), the stored session
 * is no longer that account's (or nobody's), or the count is not in the
 * active workspace. The last because the screen fetches in the workspace it
 * last rendered with, and a switch saves the new one and wipes before the
 * screen is shown it (use-workspace.ts): a note taken in that window already
 * carries the moved generation. Checked inside the queued transaction: a wipe
 * asked for after it starts is queued behind it and clears what it wrote. A
 * count discarded here is fetched again the next time the screen loads.
 *
 * Nor into a cache still recorded as ANOTHER account's (B18 final review of
 * d973727f6): that account's rows are still in it, and this account's reset
 * (sync.ts, cache-owner.ts) has not run yet, because its first sync waits for
 * a pull of the previous account's still out, or because the reset's SQLite
 * wipe failed (the next pull resets again). The reset would wipe the count
 * anyway; stored until then, it was the previous account's to keep if that
 * account signed in here again first, since its own pull keeps its own cache,
 * and this account's unsent number then showed as that account's own pending
 * edit. With NO owner recorded the count is stored: the pull that adopts the
 * cache marks it unconfirmed, and its full pull keeps it only when it returns
 * the count or the adopting account has unsent work on it (sync.ts).
 */
export async function cacheCycleCount(
  header: {
    id: string;
    organizationId: string | null;
    warehouseId: string | null;
    warehouseName: string | null;
    status: string;
    startedAt: string;
    postedAt?: string | null;
    /** Manager-set assignee. MUST round-trip through the cache: the detail
     *  screen re-hydrates from getCycleCount() right after caching, so a
     *  header cached without it un-locks the count for every non-assignee and
     *  hides Release from the assignee (the 0282 lock was dead on mobile). */
    assignedTo?: string | null;
    /** Permanent reference (0358). Null from a server without it: the number
     *  already stored is kept rather than erased. */
    countNumber?: number | null;
    /** Null from a caller that did not read them: the stored notes are kept. */
    notes?: string | null;
  },
  lines: Array<{
    id: string;
    itemId: string;
    itemName: string;
    itemSku: string;
    itemBarcode: string | null;
    itemVariantLabel?: string | null;
    expected: number;
    counted: number | null;
    updatedAt: string | null;
    /** offlineCaptureAt() of the server row (@stockpilot/core). */
    offlineCapturedAt?: string | null;
  }>,
  /** Noted with cacheWriteScope() before the fetch was sent. */
  fetchedUnder: CacheWriteScope,
): Promise<boolean> {
  const db = await getDb();
  const now = Date.now();
  let written = false;
  await withDbTransaction(db, async () => {
    if (currentCacheGeneration() !== fetchedUnder.generation) return;
    const { userId, orgId } = await liveOutboxScope();
    if (!userId || userId !== fetchedUnder.userId) return;
    if (!orgId || header.organizationId !== orgId) return;
    const owner = await getCacheOwner();
    if (owner && owner !== userId) return;
    // A count a pull that found no owner recorded marked unconfirmed can
    // carry another account's unsent edit, which the line writes below would
    // keep; the header write then confirms the count, and the pull's own
    // release no longer sees it (cycle-count-snapshot-sql.ts).
    await db.runAsync(UNCONFIRMED_LINES_RELEASE_ONE_COUNT_SQL, [header.id, userId]);
    // See CYCLE_COUNT_CACHE_HEADER_SQL: the number and notes survive a caller
    // that does not carry them.
    await db.runAsync(
      CYCLE_COUNT_CACHE_HEADER_SQL,
      [
        header.id,
        header.organizationId,
        header.status,
        header.warehouseId,
        header.warehouseName,
        header.startedAt,
        header.postedAt ?? null,
        header.assignedTo ?? null,
        now,
        now,
        header.countNumber ?? null,
        header.id,
        header.notes ?? null,
        header.id,
      ],
    );

    await writeCountLines(db, header.id, lines);
    written = true;
  });
  return written;
}

/** Rows per multi-row statement: 11 values a row, so 550 bound values, under every SQLite's limit (999 in the oldest). */
export const COUNT_LINES_CHUNK = 50;

type CountLineToStore = Parameters<typeof cacheCycleCount>[1][number];

/**
 * Stores a fetched count's lines inside the caller's transaction: server-wins
 * for clean lines, local-wins for dirty ones. It was a select and a write per
 * line, 2n native calls one after another; it is now ONE read of the lines
 * holding a pending local edit and a multi-row statement per COUNT_LINES_CHUNK
 * lines. The stored rows are the same, in the same order:
 *  - a line with a pending local edit (local_dirty = 1, found by id alone, as
 *    the per-line select did, so another count's row of that id counts too)
 *    has its metadata and expected refreshed and its counted, dirty mark and
 *    server capture time left alone;
 *  - any other line is inserted or replaced whole with local_dirty = 0.
 * A line's dirty state cannot change while this runs (only clean rows are
 * written), so reading it once is the same as reading it per line. A repeated
 * id in the list ends as its last copy, in both.
 */
export async function writeCountLines(
  db: Pick<Awaited<ReturnType<typeof getDb>>, 'getAllAsync' | 'runAsync'>,
  countId: string,
  lines: readonly CountLineToStore[],
): Promise<void> {
  if (lines.length === 0) return;
  const dirtyRows = await db.getAllAsync<{ id: string }>(
    'select id from cycle_count_lines where local_dirty = 1',
  );
  const dirty = new Set(dirtyRows.map((r) => r.id));
  const clean: CountLineToStore[] = [];
  const keep: CountLineToStore[] = [];
  for (const line of lines) (dirty.has(line.id) ? keep : clean).push(line);

  for (let at = 0; at < keep.length; at += COUNT_LINES_CHUNK) {
    const chunk = keep.slice(at, at + COUNT_LINES_CHUNK);
    // The rows exist (they are dirty), so the insert half never lands: the
    // conflict update writes only the refreshed columns.
    await db.runAsync(
      `insert into cycle_count_lines (id, count_id, item_id, item_name, item_sku, item_barcode,
            item_variant_label, expected, updated_at)
         values ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
         on conflict(id) do update set
           item_name = excluded.item_name, item_sku = excluded.item_sku,
           item_barcode = excluded.item_barcode,
           item_variant_label = excluded.item_variant_label,
           expected = excluded.expected, updated_at = excluded.updated_at`,
      chunk.flatMap((line) => [
        line.id,
        countId,
        line.itemId,
        line.itemName,
        line.itemSku,
        line.itemBarcode,
        line.itemVariantLabel ?? null,
        line.expected,
        line.updatedAt,
      ]),
    );
  }

  for (let at = 0; at < clean.length; at += COUNT_LINES_CHUNK) {
    const chunk = clean.slice(at, at + COUNT_LINES_CHUNK);
    await db.runAsync(
      `insert or replace into cycle_count_lines
           (id, count_id, item_id, item_name, item_sku, item_barcode,
            item_variant_label, expected, counted, updated_at, local_dirty,
            offline_captured_at)
         values ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)').join(', ')}`,
      chunk.flatMap((line) => [
        line.id,
        countId,
        line.itemId,
        line.itemName,
        line.itemSku,
        line.itemBarcode,
        line.itemVariantLabel ?? null,
        line.expected,
        line.counted,
        line.updatedAt,
        line.offlineCapturedAt ?? null,
      ]),
    );
  }
}

export async function getCycleCount(
  id: string,
): Promise<CycleCountSnapshot | null> {
  const db = await getDb();
  const headerRow = await db.getFirstAsync<{
    id: string;
    organization_id: string | null;
    status: string | null;
    warehouse_id: string | null;
    warehouse_name: string | null;
    started_at: string | null;
    posted_at: string | null;
    assigned_to: string | null;
    cached_at: number | null;
    count_number: number | null;
    notes: string | null;
    lines_total: number | null;
  }>(
    `select id, organization_id, status, warehouse_id, warehouse_name,
            started_at, posted_at, assigned_to, cached_at, count_number, notes, lines_total
       from cycle_counts where id = ?`,
    [id],
  );
  if (!headerRow) return null;
  // A row exists but was created by an old snapshot pull before the
  // user opened the count in detail — treat as "not yet fully cached"
  // only if cached_at is null (meaning we never wrote a full snapshot
  // for offline use).
  if (!headerRow.cached_at) return null;

  const lineRows = await db.getAllAsync<{
    id: string;
    count_id: string;
    item_id: string;
    item_name: string | null;
    item_sku: string | null;
    item_barcode: string | null;
    item_variant_label: string | null;
    expected: number;
    counted: number | null;
    updated_at: string | null;
    local_dirty: number;
    offline_captured_at: string | null;
  }>(
    `select id, count_id, item_id, item_name, item_sku, item_barcode,
            item_variant_label, expected, counted, updated_at, local_dirty,
            offline_captured_at
       from cycle_count_lines where count_id = ?`,
    [id],
  );

  return {
    header: {
      id: headerRow.id,
      organizationId: headerRow.organization_id,
      warehouseId: headerRow.warehouse_id,
      warehouseName: headerRow.warehouse_name,
      status: headerRow.status ?? 'in_progress',
      startedAt: headerRow.started_at ?? '',
      postedAt: headerRow.posted_at,
      assignedTo: headerRow.assigned_to ?? null,
      countNumber: headerRow.count_number ?? null,
      notes: headerRow.notes ?? null,
      linesTotal: headerRow.lines_total ?? null,
      cachedAt: headerRow.cached_at,
    },
    lines: lineRows.map((r) => ({
      id: r.id,
      cycleCountId: r.count_id,
      itemId: r.item_id,
      itemName: r.item_name ?? 'Unknown',
      itemSku: r.item_sku ?? '',
      itemBarcode: r.item_barcode,
      itemVariantLabel: r.item_variant_label,
      expected: r.expected,
      counted: r.counted,
      updatedAt: r.updated_at,
      localDirty: r.local_dirty === 1,
      offlineCapturedAt: r.offline_captured_at ?? null,
    })),
  };
}

/**
 * Apply a local edit to a counted-qty line. Marks the line dirty and
 * enqueues a `record_count` row in the outbox. Both writes happen
 * inside a single transaction so we never end up with a dirty line
 * that has no matching outbox entry (or vice versa).
 */
export async function updateLocalLine(
  lineId: string,
  counted: number,
): Promise<{ outboxId: number; idempotencyKey: string } | null> {
  return queueLineEdit(lineId, { kind: 'count', counted });
}

/**
 * Clear a line's saved count on this phone (B4a), as the web count screen
 * does when its box is emptied: the line is uncounted again, and a post skips
 * it instead of applying a count the box no longer shows. Marks the line dirty
 * and queues the clear (cycle-count-clear.ts) in one transaction, through the
 * same outbox as a count, so one line's counts and clears reach the server in
 * the order they were made.
 *
 * Only a line with a saved count is cleared, as on the web: with none there
 * is nothing to clear, so nothing is queued and null comes back. That is read
 * inside the transaction, where the edits of a line take turns, so a count of
 * the same line whose write was still queued when the box was emptied is
 * seen, and cleared.
 */
export async function clearLocalLine(
  lineId: string,
): Promise<{ outboxId: number; idempotencyKey: string } | null> {
  return queueLineEdit(lineId, { kind: 'clear' });
}

/** One edit of a line's count on this phone: a count, or a clear of it. */
type LineEdit = { kind: 'count'; counted: number } | { kind: 'clear' };

/**
 * THE one writer of a line edit, for updateLocalLine and clearLocalLine: the
 * line's count and dirty flag, the earlier queued edits it supersedes and its
 * own outbox row, in one transaction.
 */
async function queueLineEdit(
  lineId: string,
  edit: LineEdit,
): Promise<{ outboxId: number; idempotencyKey: string } | null> {
  const db = await getDb();
  const line = await db.getFirstAsync<{
    id: string;
    count_id: string;
  }>(
    'select id, count_id from cycle_count_lines where id = ?',
    [lineId],
  );
  if (!line) return null;

  // Whose edit this is (outbox-scope.ts). Read before the transaction: its
  // task runs statements only. Never a NULL owner (session-scope.ts): with no
  // account to name, this throws and nothing is written.
  const scope = await outboxWriteScope();
  const idempotencyKey = uuid();
  const now = Date.now();
  // Set by the insert; still 0 when a clear found nothing to clear.
  let outboxId = 0;
  await withDbTransaction(db, async () => {
    // The line is read again here, where the edits of a line take turns: a
    // wipe or a pull can remove it after the read above. Gone, nothing is
    // written or queued, and null comes back (the screens say the number was
    // not saved). A clear also needs a saved count to clear: a count of this
    // line saved a moment earlier may still be waiting its turn, and must be
    // seen (and cleared).
    const current = await db.getFirstAsync<{ counted: number | null }>(
      'select counted from cycle_count_lines where id = ?',
      [lineId],
    );
    if (!current) return;
    if (edit.kind === 'clear' && current.counted === null) return;
    await db.runAsync(
      `update cycle_count_lines
         set counted = ?, local_dirty = 1
       where id = ?`,
      [edit.kind === 'count' ? edit.counted : null, lineId],
    );
    // One live outbox row per line: this edit, a count or a clear, supersedes
    // every earlier queued edit of it (supersedeQueuedCounts). The owner is
    // always named here (outboxWriteScope).
    await supersedeQueuedCounts(db, lineId, scope.userId, now);
    // Stamped with the workspace and account it was counted under: sent
    // under that organization, and only while that account is signed in.
    const result = await db.runAsync(
      `insert into pending_actions
         (kind, idempotency_key, payload_json, created_at, organization_id, user_id,
          sends_open, sends_refused)
       values (?, ?, ?, ?, ?, ?, 0, 0)`,
      [
        'record_count',
        idempotencyKey,
        JSON.stringify(
          edit.kind === 'count'
            ? {
                cycleCountId: line.count_id,
                lineId: line.id,
                countedQuantity: edit.counted,
                // When the count was taken (server 0369): a count synced
                // later is measured against the quantity on record at THIS
                // moment, not at arrival, so a pick in between is not a
                // phantom variance. Device clock; the server corrects its
                // skew (cycle-count-record-body.ts).
                capturedAt: new Date(now).toISOString(),
              }
            : // No countedQuantity, ever (cycle-count-clear.ts).
              clearCountPayload(line.count_id, line.id),
        ),
        now,
        scope.orgId,
        scope.userId,
      ],
    );
    outboxId = result.lastInsertRowId as number;
  });
  return outboxId > 0 ? { outboxId, idempotencyKey } : null;
}

/**
 * ═══ ONE LIVE OUTBOX ROW PER LINE ═══
 *
 * A newer edit of a line supersedes every earlier queued edit of it. Runs
 * INSIDE the caller's transaction (queueLineEdit for a count or a clear,
 * mirrorRecordedCount).
 *
 * Every edit used to append a fresh record_count row and the drain sent
 * them oldest-first, so an operator who counted 5, then corrected to 7
 * while offline, could have the 5 land AFTER the 7 when a retry
 * reordered them — the correction was lost to the server. An edit
 * supersedes every earlier queued edit for the same line; a row already
 * 'sending' is in flight and must not be touched (the drain-side
 * newest-wins check in cycle-count-sync covers that window). A clear is
 * an edit like a count (B4a): it supersedes the count it clears, and a
 * count typed after it, or recorded by the AI shelf scan, supersedes the
 * clear.
 *
 * ACROSS ACCOUNTS TOO. Another account's queued count of this line is
 * held until they sign in here again; sent then, the OLDER count would
 * overwrite this newer one on the server. So it is superseded like any
 * other earlier edit, but kept as a record for its owner (rejected, with
 * the reason) instead of being deleted: held rows are never removed
 * automatically. Only this account's own earlier edits (and legacy ones)
 * are deleted. The owner is always named (`userId`, never null), so the
 * two statements split the line's rows exactly, with no "nobody" case that
 * could delete someone else's.
 */
async function supersedeQueuedCounts(
  db: Awaited<ReturnType<typeof getDb>>,
  lineId: string,
  userId: string,
  now: number,
): Promise<void> {
  await db.runAsync(
    `update pending_actions
        set status = 'rejected', last_error = ?, last_attempt_at = ?
      where kind = 'record_count'
        and status in ('pending','failed')
        and json_extract(payload_json, '$.lineId') = ?
        and ${HELD_FOR_OTHER_SQL}`,
    [REPLACED_BY_LATER_COUNT, now, lineId, userId],
  );
  await db.runAsync(
    `delete from pending_actions
      where kind = 'record_count'
        and status in ('pending','failed')
        and json_extract(payload_json, '$.lineId') = ?
        and ${OWNED_BY_USER_SQL}`,
    [lineId, userId],
  );
}

/**
 * The phone's copy of a count the SERVER HAS ALREADY RECORDED. The AI shelf
 * scan records each line online (with its aiScanId), then copies the count
 * here so the count screen shows it without waiting for a pull.
 *
 * NO OUTBOX ROW. The server has this count, so there is nothing to send: a
 * queued copy replayed without the aiScanId (wiping the scan link) and doubled
 * the requests against the route's rate limit (SP-036). The scan used to queue
 * one through updateLocalLine and delete it straight after, which left a
 * moment in which a drain could send it, and since docket B10 updateLocalLine
 * refuses to queue at all while the saved workspace is another account's, so
 * the scan said a count the server had saved "couldn't save". With no row to
 * stamp, no workspace is needed.
 *
 * Every earlier queued edit of the line, a count or a clear (B4a), is
 * superseded exactly as a typed count supersedes it (supersedeQueuedCounts):
 * sent after the scan, an older count would overwrite this newer one on the
 * server, and an older clear would uncount it. The line stays
 * marked unsynced only while a row for it is still on its way ('sending').
 * A line this phone does not hold is left alone, as updateLocalLine leaves it.
 *
 * `userId` is the account the server recorded the count for: the one whose
 * session sent it.
 */
export async function mirrorRecordedCount(
  lineId: string,
  counted: number,
  userId: string,
): Promise<void> {
  const db = await getDb();
  const line = await db.getFirstAsync<{ id: string }>(
    'select id from cycle_count_lines where id = ?',
    [lineId],
  );
  if (!line) return;
  const now = Date.now();
  await withDbTransaction(db, async () => {
    await supersedeQueuedCounts(db, lineId, userId, now);
    await db.runAsync(
      `update cycle_count_lines
          set counted = ?,
              local_dirty = case when exists (
                select 1 from pending_actions
                 where kind = 'record_count'
                   and status in ('pending','failed','sending')
                   and json_extract(payload_json, '$.lineId') = ?
              ) then 1 else 0 end
        where id = ?`,
      [counted, lineId, lineId],
    );
  });
}

/**
 * How many `record_count` outbox rows are pending or failed for a
 * given cycle count? UI uses this for the "N pending" badge and for the
 * "Sync first" gate on posting.
 *
 * The LIVE account's rows only (and legacy ones). Another account's queued
 * edits are held until that account signs in again, so counting them would
 * block this person from posting the count indefinitely.
 */
export async function pendingCountFor(cycleCountId: string): Promise<number> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  const row = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions
       where kind = 'record_count'
         and status in ('pending','failed','sending')
         and json_extract(payload_json, '$.cycleCountId') = ?
         and ${OWNED_BY_USER_SQL}`,
    [cycleCountId, userId],
  );
  return row?.n ?? 0;
}

/** The sync badge's tally: the live account's unsynced rows, never another's. */
export async function totalPendingCount(): Promise<number> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  const row = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions
       where status in ('pending','failed','sending')
         and ${OWNED_BY_USER_SQL}`,
    [userId],
  );
  return row?.n ?? 0;
}

/**
 * The holding screen's tally (authenticator-set-up-screen.tsx): the live
 * account's unsynced rows (and legacy ones, as the badge counts them) that
 * are sent under `orgId`: its own rows, and rows with no workspace of their
 * own while `orgId` is the account's saved workspace (outbox-scope.ts sends
 * those under it). Never another workspace's.
 */
export async function pendingCountInWorkspace(orgId: string): Promise<number> {
  const db = await getDb();
  const { userId, orgId: savedOrgId } = await liveOutboxScope();
  const row = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions
       where status in ('pending','failed','sending')
         and ${OWNED_BY_USER_SQL}
         and (organization_id = ?
              or (? = 1 and (organization_id is null or organization_id = '')))`,
    [userId, orgId, savedOrgId === orgId ? 1 : 0],
  );
  return row?.n ?? 0;
}

export interface OutboxRow {
  id: number;
  kind: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  attempts: number;
  lastAttemptAt: number | null;
  status: string;
  /** The organization it was queued in; NULL on a legacy row. */
  organizationId: string | null;
  /** The account that queued it; NULL on a legacy row (outbox-scope.ts). */
  userId: string | null;
  /** Enqueue time (ms since epoch, device clock). A record_count row queued
   *  before capturedAt was stamped into its payload falls back to this. */
  createdAt?: number | null;
  /** Sends that went out with no refusal answer; NULL when not recorded (parked-access-words.ts SendRecord). */
  sendsOpen?: number | null;
  /** Sends answered with a refusal; NULL when not recorded. */
  sendsRefused?: number | null;
}

/** A queued outbox row, and whether its retry backoff has elapsed. */
export interface QueuedOutboxRow extends OutboxRow {
  due: boolean;
}

/**
 * EVERY queued (pending or failed) outbox row, oldest first, each marked
 * `due` once its backoff has elapsed. Rows in 'failed' state use exponential
 * backoff: a row with N attempts must wait min(2^N * 1s, 5min) before it is
 * due again.
 *
 * Rows still in backoff are returned too, on purpose. The drain's newest-wins
 * check (outbox-order.ts) must see every row for a line: it used to see only
 * the due ones, so a count whose send had failed (in backoff) was invisible
 * while the operator's correction queued behind it was sent and acked, and
 * then, its backoff over and the only row left for the line, the OLD count was
 * sent and overwrote the correction on the server. The drain supersedes
 * across all rows and sends only a due one.
 */
export async function outboxQueued(now: number = Date.now()): Promise<QueuedOutboxRow[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: number;
    kind: string;
    idempotency_key: string;
    payload_json: string;
    attempts: number;
    last_attempt_at: number | null;
    status: string;
    organization_id: string | null;
    user_id: string | null;
    created_at: number | null;
    sends_open: number | null;
    sends_refused: number | null;
  }>(
    `select id, kind, idempotency_key, payload_json, attempts,
            last_attempt_at, status, organization_id, user_id, created_at,
            sends_open, sends_refused
       from pending_actions
      where status in ('pending','failed')
      order by created_at asc`,
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    idempotencyKey: r.idempotency_key,
    payload: safeParse(r.payload_json),
    attempts: r.attempts,
    lastAttemptAt: r.last_attempt_at,
    status: r.status,
    organizationId: r.organization_id ?? null,
    userId: r.user_id ?? null,
    createdAt: r.created_at ?? null,
    sendsOpen: r.sends_open ?? null,
    sendsRefused: r.sends_refused ?? null,
    due: isDue(r.attempts, r.last_attempt_at, r.status, now),
  }));
}

function isDue(
  attempts: number,
  lastAttemptAt: number | null,
  status: string,
  now: number,
): boolean {
  if (status === 'pending') return true;
  if (!lastAttemptAt) return true;
  // A phone clock set back leaves the last attempt in the future: that row is
  // due, never held longer than the wait it was meant to have (N62, as
  // drain-failure.ts keptRowDue since N61).
  if (lastAttemptAt > now) return true;
  const delay = Math.min(2 ** attempts * 1000, 5 * 60 * 1000);
  return now - lastAttemptAt >= delay;
}

/**
 * Mark an outbox row as successfully synced: delete the outbox row
 * and clear the matching line's local_dirty flag — both inside a
 * single transaction so a crash mid-ack can't leave dirty=1 with
 * no outbox row.
 */
export async function outboxAck(id: number): Promise<void> {
  const db = await getDb();
  await withDbTransaction(db, async () => {
    await clearLineDirtyUnlessStillQueued(db, id);
    await db.runAsync('delete from pending_actions where id = ?', [id]);
  });
}

/**
 * THE one copy of the dirty-flag bookkeeping, shared by every way an outbox
 * row settles (ack, terminal rejection, discard). Runs INSIDE the caller's
 * transaction, before the row itself is deleted or parked.
 *
 * Clears the edited line's `local_dirty` unless another live row for the same
 * line is still queued: the user may have edited one line twice offline, and
 * the flag must stay until the LAST live row settles. Without it the count
 * screen shows a line flagged unsynced forever with no row left to sync it.
 */
async function clearLineDirtyUnlessStillQueued(
  db: Awaited<ReturnType<typeof getDb>>,
  id: number,
): Promise<void> {
  const row = await db.getFirstAsync<{ payload_json: string }>(
    'select payload_json from pending_actions where id = ?',
    [id],
  );
  if (!row) return;
  const payload = safeParse(row.payload_json);
  const lineId = typeof payload.lineId === 'string' ? payload.lineId : null;
  if (!lineId) return;
  const other = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions
       where kind = 'record_count'
         and id != ?
         and status in ('pending','failed','sending')
         and json_extract(payload_json, '$.lineId') = ?`,
    [id, lineId],
  );
  if (!other || other.n === 0) {
    await db.runAsync('update cycle_count_lines set local_dirty = 0 where id = ?', [lineId]);
  }
}

/**
 * TERMINAL rejection of a cycle-count outbox row — the counterpart to
 * `outboxAck` for a write the server will never accept (today: a 401 while the
 * account is known disabled).
 *
 * Two things must happen, and they must happen TOGETHER:
 *
 *   1. the row goes to 'rejected', so neither drain re-reads it — this is what
 *      stops the count edit replaying the moment the account is re-enabled;
 *   2. the line's `local_dirty` flag is cleared, exactly as `outboxAck` does.
 *
 * Without (2) the count screen shows a line flagged unsynced forever with no
 * outbox row left that could ever move it. Without the shared transaction, a
 * crash in between leaves precisely that state. So this mirrors `outboxAck`'s
 * bookkeeping — including its guard: if the user edited the same line twice
 * offline, the flag stays set until the LAST live row for that line settles.
 *
 * Unlike `outboxAck` the row is NOT deleted. It is the local record of work the
 * counter believed they had saved, and it is the only way to tell them what
 * became of it.
 */
export async function outboxReject(id: number, error: string): Promise<void> {
  const db = await getDb();
  await withDbTransaction(db, async () => {
    await clearLineDirtyUnlessStillQueued(db, id);
    // Same terminal write engine 1 uses, as the plain statement: this task is
    // already inside a transaction, so the status change and the dirty clear
    // commit as one unit (markRejected itself would queue behind this task).
    await markRejectedWithin(db, id, error);
  });
}

/**
 * The send failed and will be retried. `refused`: the server answered it with
 * a refusal (drain-failure.ts answeredWithRefusal), recorded as a send that
 * changed nothing; any other failure leaves it open (queue.ts markFailed).
 */
export async function outboxBumpFailure(id: number, error: string, refused = false): Promise<void> {
  const answered = refused ? 1 : 0;
  // Queued like every outbox write (db.ts queuedWrite): a plain statement
  // inside another flow's open transaction is undone by that flow's ROLLBACK.
  await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions
          set status = 'failed',
              attempts = attempts + 1,
              last_attempt_at = ?,
              last_error = ?,
              sends_open = sends_open - ?,
              sends_refused = sends_refused + ?
        where id = ?`,
      [Date.now(), error.slice(0, 1000), answered, answered, id],
    ),
  );
}

/**
 * The row is going on the wire now. A legacy row missing its organization or
 * user is stamped with the send's scope in the same statement (see queue.ts
 * markSending): it is only ever sent under the first account that sent it.
 * The send is counted open, as queue.ts markSending does.
 */
export async function outboxMarkSending(
  id: number,
  owner?: { orgId: string | null; userId: string },
): Promise<void> {
  await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions
          set status = 'sending',
              last_attempt_at = ?,
              sends_open = sends_open + 1,
              organization_id = coalesce(organization_id, ?),
              user_id = coalesce(user_id, ?)
        where id = ?`,
      [Date.now(), owner?.orgId ?? null, owner?.userId ?? null, id],
    ),
  );
}

/**
 * Per-cycle-count "any unsynced edit" check. Used by the list page
 * to show a "N pending sync" pill.
 */
export async function dirtyLineCounts(): Promise<Map<string, number>> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ count_id: string; n: number }>(
    `select count_id, count(*) as n
       from cycle_count_lines
      where local_dirty = 1
      group by count_id`,
  );
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.count_id, r.n);
  return out;
}

/**
 * Whether this stored count was fetched from the server by the signed-in
 * account in its saved workspace (cycle-count-snapshot-sql.ts
 * COUNT_STORED_FOR_ACCOUNT_SQL): the one stored count a screen may show while
 * the member's access is 'not-synced' (screen-access.ts).
 */
export async function countStoredForLiveAccount(id: string): Promise<boolean> {
  const orgId = await storedForAccountWorkspace();
  if (!orgId) return false;
  const db = await getDb();
  const row = await db.getFirstAsync<{ ok: number }>(COUNT_STORED_FOR_ACCOUNT_SQL, [id, orgId]);
  return row !== null;
}

/** listCachedCycleCounts, narrowed to the counts countStoredForLiveAccount accepts. */
export async function listCountsStoredForLiveAccount(): Promise<CachedCycleCountHeader[]> {
  const orgId = await storedForAccountWorkspace();
  if (!orgId) return [];
  return readCachedHeaders(CACHED_CYCLE_COUNTS_FOR_ACCOUNT_LIST_SQL, [orgId]);
}

/**
 * The live workspace, when the cache is recorded as the signed-in account's
 * (db.ts getCacheOwner); otherwise null, and no stored count is this
 * member's.
 */
async function storedForAccountWorkspace(): Promise<string | null> {
  const { userId, orgId } = await liveOutboxScope();
  if (!userId || !orgId) return null;
  return (await getCacheOwner()) === userId ? orgId : null;
}

export async function listCachedCycleCounts(): Promise<CachedCycleCountHeader[]> {
  return readCachedHeaders(CACHED_CYCLE_COUNTS_LIST_SQL, []);
}

async function readCachedHeaders(
  sql: string,
  params: string[],
): Promise<CachedCycleCountHeader[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: string;
    organization_id: string | null;
    status: string | null;
    warehouse_id: string | null;
    warehouse_name: string | null;
    started_at: string | null;
    posted_at: string | null;
    assigned_to: string | null;
    cached_at: number | null;
    count_number: number | null;
    notes: string | null;
  }>(sql, params);
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organization_id,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    status: r.status ?? 'in_progress',
    startedAt: r.started_at ?? '',
    postedAt: r.posted_at,
    assignedTo: r.assigned_to ?? null,
    countNumber: r.count_number ?? null,
    notes: r.notes ?? null,
    cachedAt: r.cached_at ?? 0,
  }));
}

function uuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}
