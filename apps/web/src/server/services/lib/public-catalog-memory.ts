import 'server-only';

/**
 * A public request link's item details, kept in THIS server instance's memory.
 *
 * Link pages do not use the shared data cache (unstable_cache, 'use cache'):
 * that cache labels what it keeps with the page's address, and a link page's
 * address is the link itself (app/token-route-cache.guard.test.ts). So the
 * link page's item details (getPublicCatalogForLink in ../public-catalog.ts)
 * are kept here instead:
 *
 *   - for PUBLIC_CATALOG_KEEP_MS (60 s) from when their read began;
 *   - keyed by link, organization, warehouse and availability display mode,
 *     so two links or two warehouses never share an entry, and a display-mode
 *     change starts a new one;
 *   - at most PUBLIC_CATALOG_MAX_ITEMS items in all (see its note for the
 *     memory that bounds); expired entries are removed on every call, then the
 *     oldest go until the total fits;
 *   - never a failure: a read that throws is dropped, so the next request
 *     reads again;
 *   - one read at a time per key: requests that arrive while a read is
 *     running share it.
 *
 * WHICH ITEMS A VISITOR SEES IS NEVER TAKEN FROM HERE. getPublicCatalogForLink
 * asks the eligibility function on every view and shows only the kept items
 * it names, so a Hide, a removal or a switched-off type disappears on the
 * next view from every instance, whatever this memory still holds. What can
 * lag up to 60 s on an instance that kept an entry is the item details only:
 * public name, description, category label, cover, blur placeholder, stock
 * shown, and the order the list is sorted in.
 *
 * A change to a link, its entries or an organization's item visibility also
 * drops the entries ON THIS INSTANCE at once (forgetPublicCatalog,
 * forgetOrgPublicCatalogs), so the instance that made the change reads the
 * details again.
 */

/** How long an entry is served, from when its read began. */
export const PUBLIC_CATALOG_KEEP_MS = 60_000;

/**
 * The most items one instance keeps, over all entries.
 *
 * An item is at most about 10 KB here: a display name of at most 300
 * characters and a description of at most 2,000 (0261's checks; two bytes a
 * character when not Latin-1, so up to 4.6 KB), a blur image of at most 2,000
 * (0122's check, base64, one byte each), a cover URL under 2,000 (cut in
 * public-catalog.ts), a category label, two ids, and the objects around them.
 * A link shows at most 500 items (CATALOG_LIMIT), so 5,000 items is ten full
 * links, about 50 MB in the worst case; a typical item (a short description, a
 * blur image of a few hundred characters, no cover) is nearer 1.5 KB, about
 * 8 MB in all.
 */
export const PUBLIC_CATALOG_MAX_ITEMS = 5_000;

export interface PublicCatalogKey {
  linkId: string;
  organizationId: string;
  warehouseId: string;
  availabilityDisplay: 'exact' | 'bucket' | 'none';
}

interface Kept {
  linkId: string;
  organizationId: string;
  /** Epoch ms after which the entry is not served. */
  keptUntil: number;
  value: Promise<unknown>;
  /** The answer, once the read answered (undefined while it runs). */
  answer?: unknown;
  /** Items counted against PUBLIC_CATALOG_MAX_ITEMS (0 while the read runs;
   *  at least 1 once it answered, so empty entries are bounded too). */
  items: number;
}

/** Insertion order is age order: every entry lives the same time. */
const kept = new Map<string, Kept>();
let keptItems = 0;

function keyOf(key: PublicCatalogKey): string {
  return JSON.stringify([key.linkId, key.organizationId, key.warehouseId, key.availabilityDisplay]);
}

function remove(id: string, entry: Kept): void {
  if (kept.get(id) !== entry) return;
  kept.delete(id);
  keptItems -= entry.items;
}

/** Removes every expired entry. Runs on every call; the map holds at most a
 *  few thousand entries, so a full pass is microseconds. */
function removeExpired(now: number): void {
  for (const [id, entry] of kept) {
    if (entry.keptUntil <= now) remove(id, entry);
  }
}

/** Drops the oldest entries until the item total fits the cap. */
function fitCap(): void {
  for (const [id, entry] of kept) {
    if (keptItems <= PUBLIC_CATALOG_MAX_ITEMS) return;
    remove(id, entry);
  }
}

/**
 * The kept value for `key`, or `load()`'s, kept for PUBLIC_CATALOG_KEEP_MS
 * and counted as `countItems(value)` items. A `load()` that rejects rejects
 * for every request that shared it and is not kept.
 */
export function keptPublicCatalog<T>(
  key: PublicCatalogKey,
  load: () => Promise<T>,
  countItems: (value: T) => number,
): Promise<T> {
  const now = Date.now();
  removeExpired(now);
  const id = keyOf(key);
  const hit = kept.get(id);
  if (hit) return hit.value as Promise<T>;
  const value = load();
  const entry: Kept = {
    linkId: key.linkId,
    organizationId: key.organizationId,
    keptUntil: now + PUBLIC_CATALOG_KEEP_MS,
    value,
    items: 0,
  };
  kept.set(id, entry);
  value.then(
    (answer) => {
      // Only this read's own entry: a forget, or a newer read, may own the key now.
      if (kept.get(id) !== entry) return;
      entry.answer = answer;
      entry.items = Math.max(1, countItems(answer));
      keptItems += entry.items;
      fitCap();
    },
    () => remove(id, entry),
  );
  return value;
}

/**
 * Drops `stale` (an answer this memory gave) when it is still the entry for
 * `key`, then answers as keptPublicCatalog: a newer entry another request
 * already started is used as is. For a kept answer that no longer covers what
 * the caller must show.
 */
export function replaceKeptPublicCatalog<T>(
  key: PublicCatalogKey,
  stale: T,
  load: () => Promise<T>,
  countItems: (value: T) => number,
): Promise<T> {
  const id = keyOf(key);
  const entry = kept.get(id);
  if (entry && entry.answer === stale) remove(id, entry);
  return keptPublicCatalog(key, load, countItems);
}

/** Drops every entry of one link (all its warehouses and display modes) on
 *  this instance. Answers how many were dropped. */
export function forgetPublicCatalog(linkId: string): number {
  let dropped = 0;
  for (const [id, entry] of kept) {
    if (entry.linkId === linkId) {
      remove(id, entry);
      dropped += 1;
    }
  }
  return dropped;
}

/** Drops every entry of every link of one organization on this instance.
 *  Answers how many were dropped. */
export function forgetOrgPublicCatalogs(organizationId: string): number {
  let dropped = 0;
  for (const [id, entry] of kept) {
    if (entry.organizationId === organizationId) {
      remove(id, entry);
      dropped += 1;
    }
  }
  return dropped;
}

/** Drops every entry (tests). */
export function forgetAllPublicCatalogs(): void {
  kept.clear();
  keptItems = 0;
}

/** How many entries and items are kept (tests). */
export function keptPublicCatalogSize(): { entries: number; items: number } {
  return { entries: kept.size, items: keptItems };
}
