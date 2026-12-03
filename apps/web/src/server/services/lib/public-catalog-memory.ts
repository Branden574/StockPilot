import 'server-only';

/**
 * A public request link's catalog, kept in THIS server instance's memory.
 *
 * Link pages do not use the shared data cache (unstable_cache, 'use cache'):
 * that cache labels what it keeps with the page's address, and a link page's
 * address is the link itself (app/token-route-cache.guard.test.ts). So the
 * link page's catalog (getPublicCatalogForLink in ../public-catalog.ts) is
 * kept here instead:
 *
 *   - for PUBLIC_CATALOG_KEEP_MS (60 s, the old cache's revalidate window)
 *     from when its read began;
 *   - keyed by link, organization, warehouse and availability display mode,
 *     the old cache's key parts, so two links or two warehouses never share
 *     an entry, and a display-mode change starts a new one;
 *   - at most PUBLIC_CATALOG_MAX_ENTRIES entries: expired ones go first, then
 *     the oldest. An entry holds at most 500 public-safe rows (CATALOG_LIMIT),
 *     so the cap bounds this map to tens of megabytes in the worst case;
 *   - never a failure: a read that throws is dropped, so the next request
 *     reads again (the old cache never kept a throw either);
 *   - one read at a time per key: requests that arrive while a read is
 *     running share it.
 *
 * A change to a link, its entries or an organization's item visibility drops
 * the entries ON THIS INSTANCE at once (forgetPublicCatalog,
 * forgetOrgPublicCatalogs). OTHER INSTANCES CAN SERVE THE OLD CATALOG FOR UP
 * TO 60 SECONDS after such a change. What keeps that safe: the submit route
 * re-checks every line against the database and refuses what is no longer
 * eligible, and getPublicCatalogForLink removes items hidden from ordering
 * since the entry's read on every render (withoutRecentlyHidden).
 */

/** How long an entry is served, from when its read began. */
export const PUBLIC_CATALOG_KEEP_MS = 60_000;

/** The most entries one instance keeps. */
export const PUBLIC_CATALOG_MAX_ENTRIES = 100;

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
}

/** Insertion order is age order: every entry lives the same time. */
const kept = new Map<string, Kept>();

function keyOf(key: PublicCatalogKey): string {
  return JSON.stringify([key.linkId, key.organizationId, key.warehouseId, key.availabilityDisplay]);
}

/** Drops expired entries, then the oldest, until one more fits. */
function makeRoom(now: number): void {
  if (kept.size < PUBLIC_CATALOG_MAX_ENTRIES) return;
  for (const [id, entry] of kept) {
    if (entry.keptUntil <= now) kept.delete(id);
  }
  for (const id of kept.keys()) {
    if (kept.size < PUBLIC_CATALOG_MAX_ENTRIES) break;
    kept.delete(id);
  }
}

/**
 * The kept value for `key`, or `load()`'s, kept for PUBLIC_CATALOG_KEEP_MS.
 * A `load()` that rejects rejects for every request that shared it and is
 * not kept.
 */
export function keptPublicCatalog<T>(key: PublicCatalogKey, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const id = keyOf(key);
  const hit = kept.get(id);
  if (hit && hit.keptUntil > now) return hit.value as Promise<T>;
  if (hit) kept.delete(id);
  makeRoom(now);
  const value = load();
  const entry: Kept = {
    linkId: key.linkId,
    organizationId: key.organizationId,
    keptUntil: now + PUBLIC_CATALOG_KEEP_MS,
    value,
  };
  kept.set(id, entry);
  value.catch(() => {
    // Only this read's own entry: a forget, or a newer read, may own the key now.
    if (kept.get(id) === entry) kept.delete(id);
  });
  return value;
}

/** Drops every entry of one link (all its warehouses and display modes) on
 *  this instance. Answers how many were dropped. */
export function forgetPublicCatalog(linkId: string): number {
  let dropped = 0;
  for (const [id, entry] of kept) {
    if (entry.linkId === linkId) {
      kept.delete(id);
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
      kept.delete(id);
      dropped += 1;
    }
  }
  return dropped;
}

/** Drops every entry (tests). */
export function forgetAllPublicCatalogs(): void {
  kept.clear();
}

/** How many entries are kept (tests). */
export function keptPublicCatalogCount(): number {
  return kept.size;
}
