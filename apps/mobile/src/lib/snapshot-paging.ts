/**
 * THE PAGED SNAPSHOT PULL: the request, the progress record and the checks.
 *
 * The snapshot route (apps/web/src/app/api/v1/mobile/snapshot/route.ts,
 * items-paging.ts) can answer the items a page at a time when asked:
 *
 *   ?itemsLimit=<n>                 page one: the whole answer, its items the
 *                                   first page in id order, and
 *                                   `itemsNextCursor` (the page's last id)
 *                                   only when more items remain.
 *   ?itemsLimit=<n>&itemsAfter=<id> a later page: `serverTime`, `items`,
 *                                   `itemsNextCursor`, nothing else. On a delta
 *                                   the same `since` is sent again, or the page
 *                                   would be every item there is.
 *
 * The phone asks for pages on every pull. An answer with no `itemsNextCursor`
 * is complete and is applied as it always was (an older server ignores the
 * parameter and answers with everything).
 *
 * A pull of more than one page keeps a PROGRESS RECORD in `meta`
 * (PULL_PROGRESS_META_KEY). Page one writes everything it writes today except
 * the destructive end steps (the sweep of items older than the pull's stamp,
 * the unconfirmed-row deletes) and the cursor; each later page writes its
 * items with the same stamp; the last page runs the end steps, writes the
 * cursor (page one's serverTime) and empties the record. A pull that dies part
 * way leaves the old cache plus fresher rows, the old cursor, and the record,
 * and the next pull continues from it (sync.ts).
 *
 * Pure: no device store, no network. Tested in snapshot-paging.test.ts and
 * through the pull in sync.paging.test.ts.
 */

/** The items asked for in one request. The server clamps this to 500..5000. */
export const ITEMS_PAGE_LIMIT = 2000;

/** `meta` key of the progress record of a pull of more than one page. */
export const PULL_PROGRESS_META_KEY = 'pull_progress';

/**
 * `meta` key: the server said its list of removed items was not complete
 * (`removedCut`), so the next pull is a full one. Cleared when a full pull
 * completes. An empty value reads as not set.
 */
export const FULL_PULL_OWED_META_KEY = 'full_pull_owed';

/** A record older than this is dropped and the pull is decided as usual. */
export const PROGRESS_MAX_AGE_MS = 60 * 60 * 1000;

/** The snapshot request: `since` on a delta, and the page asked for. */
export function snapshotPath(since: string | null, itemsAfter: string | null): string {
  const params: string[] = [];
  if (since) params.push(`since=${encodeURIComponent(since)}`);
  params.push(`itemsLimit=${ITEMS_PAGE_LIMIT}`);
  if (itemsAfter) params.push(`itemsAfter=${encodeURIComponent(itemsAfter)}`);
  return `/api/v1/mobile/snapshot?${params.join('&')}`;
}

/** What a pull of more than one page keeps between its pages. */
export interface PullProgress {
  v: 1;
  /** Page one's serverTime: the cursor written when the last page is in. */
  t0: string;
  /** The row stamp every page of this pull writes (the sweep removes older rows). */
  stamp: number;
  /** The last id of the page written last: the next page starts after it. */
  afterId: string;
  userId: string | null;
  orgId: string | null;
  /** db.ts currentCacheGeneration() and account-epoch.ts accountEpoch() when the pull began. */
  generation: number;
  epoch: number;
  startedAt: number;
  mode: 'full' | 'delta';
  /** The cursor a delta was asked from; null on a full pull. */
  since: string | null;
  /** Full pull: page one's answer allowed the kit sweep (decided from page one's own lists). */
  sweepBundles: boolean;
  /** Items written by this pull so far (for "Loading items: N so far"). */
  stored: number;
}

export function serializeProgress(p: PullProgress): string {
  return JSON.stringify(p);
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNullableStr = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The record, or null when there is none, it is empty, or it is not one we wrote. */
export function parseProgress(raw: string | null): PullProgress | null {
  if (!raw) return null;
  let v: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    v = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (v.v !== 1) return null;
  if (!isStr(v.t0) || !isStr(v.afterId)) return null;
  if (!isCount(v.stamp) || !isCount(v.generation) || !isCount(v.epoch)) return null;
  if (!isCount(v.startedAt) || !isCount(v.stored)) return null;
  if (!isNullableStr(v.userId) || !isNullableStr(v.orgId) || !isNullableStr(v.since)) return null;
  if (v.mode !== 'full' && v.mode !== 'delta') return null;
  if (typeof v.sweepBundles !== 'boolean') return null;
  // A delta names the cursor it was asked from; a full pull has none.
  if (v.mode === 'delta' ? v.since === null : v.since !== null) return null;
  return {
    v: 1,
    t0: v.t0,
    stamp: v.stamp,
    afterId: v.afterId,
    userId: v.userId,
    orgId: v.orgId,
    generation: v.generation,
    epoch: v.epoch,
    startedAt: v.startedAt,
    mode: v.mode,
    since: v.since,
    sweepBundles: v.sweepBundles,
    stored: v.stored,
  };
}

/** Whose pull this is now: the live account, workspace, cache generation and account epoch. */
export interface PullScope {
  userId: string | null;
  orgId: string | null;
  generation: number;
  epoch: number;
  now: number;
}

/** Whether the account and workspace live now are the record's. */
export function sameAccountAndWorkspace(
  p: Pick<PullProgress, 'userId' | 'orgId'>,
  live: { userId: string | null; orgId: string | null },
): boolean {
  return p.userId === live.userId && p.orgId === live.orgId;
}

/**
 * Whether a record is this device's pull to continue: the same account,
 * workspace, cache generation and account epoch, and younger than
 * PROGRESS_MAX_AGE_MS. (generation and epoch are per app run: a record
 * written by an earlier run matches only when both are as they were, and
 * otherwise the pull starts clean.)
 */
export function progressUsable(p: PullProgress, scope: PullScope): boolean {
  if (!sameAccountAndWorkspace(p, scope)) return false;
  if (p.generation !== scope.generation || p.epoch !== scope.epoch) return false;
  const age = scope.now - p.startedAt;
  return age >= 0 && age < PROGRESS_MAX_AGE_MS;
}

/** What a page-one answer says about more pages. */
export type PageOneCursor =
  | { kind: 'complete' }
  | { kind: 'more'; cursor: string }
  | { kind: 'invalid' };

/**
 * `itemsNextCursor` on page one: absent (or null) means the answer is
 * complete; a non-empty string means more pages; anything else is an answer
 * this phone cannot trust to be complete, and nothing of it is applied.
 */
export function pageOneCursor(answer: { itemsNextCursor?: unknown }): PageOneCursor {
  const c = answer.itemsNextCursor;
  if (c === undefined || c === null) return { kind: 'complete' };
  if (typeof c === 'string' && c.length > 0) return { kind: 'more', cursor: c };
  return { kind: 'invalid' };
}

/** A later page's answer, judged against the cursor it was asked from. */
export type LaterPage =
  | { kind: 'page'; next: string | null }
  | { kind: 'not-a-page' };

/**
 * A later page carries only items and, when more remain, the cursor. An answer
 * that carries `warehouses` (the whole answer: a server that ignored the
 * parameters), whose `items` is not a list, whose first item does not sort
 * after the cursor, or whose own cursor does not move on, is not a later page.
 * Ids are compared as the server orders them (uuid text, lower case).
 */
export function readLaterPage(
  answer: { warehouses?: unknown; items?: unknown; itemsNextCursor?: unknown },
  afterId: string,
): LaterPage {
  if (answer.warehouses !== undefined) return { kind: 'not-a-page' };
  const items = answer.items;
  if (!Array.isArray(items)) return { kind: 'not-a-page' };
  const first: unknown = items[0];
  if (items.length > 0) {
    const id = (first as { id?: unknown } | null)?.id;
    if (typeof id !== 'string' || id.toLowerCase() <= afterId.toLowerCase()) {
      return { kind: 'not-a-page' };
    }
  }
  const c = answer.itemsNextCursor;
  if (c === undefined || c === null) return { kind: 'page', next: null };
  if (typeof c !== 'string' || c.length === 0 || c.toLowerCase() <= afterId.toLowerCase()) {
    return { kind: 'not-a-page' };
  }
  return { kind: 'page', next: c };
}

/*
 * What a screen shows while a paged FULL pull is out. Held in memory by the
 * pull (sync.ts), read by use-items-loading.ts.
 */
let loadingStored: number | null = null;
const loadingListeners = new Set<() => void>();

/** Items stored so far by the paged full pull running now; null when none is. */
export function itemsLoadingNow(): number | null {
  return loadingStored;
}

export function setItemsLoading(stored: number | null): void {
  if (loadingStored === stored) return;
  loadingStored = stored;
  for (const fn of [...loadingListeners]) fn();
}

export function subscribeItemsLoading(fn: () => void): () => void {
  loadingListeners.add(fn);
  return () => {
    loadingListeners.delete(fn);
  };
}
