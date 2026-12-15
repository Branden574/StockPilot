import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * The three cached storefront loaders (phone ordering PO-2, plan section 1:
 * frozen). unstable_cache's implicit key hashes the wrapped callback, so
 * editing a callback's text rotates its cache key on deploy and every warm
 * catalog goes cold (memory reference_orders_storefront_perf). Phone ordering
 * reads through them and must never edit them: this pins each initializer's
 * exact source text (the unstable_cache call: callback, key parts, options).
 * A deliberate change updates the pin in the same commit, with the reason.
 */

const FILE = path.resolve(__dirname, 'orders-new-catalog.ts');

const PINS: Record<string, string> = {
  // Re-pinned 2026-12-10 (F11-3, cache size tripwires): the thumb map and the
  // delivery sites callbacks each report their own size to the error reporter
  // when it passes 75 % of Next's 2 MB entry limit (server/services/lib/
  // cache-entry-size.ts). The value, the key parts, the TTLs and the tags are
  // unchanged; the callback edit rotates each implicit key once on deploy (one
  // cache miss per entry; the prewarm cron refills them).
  // Re-pinned 2026-12-09: a comment inside loadCatalogThumbMapCached named a real
  // warehouse and now says Warehouse A. Code, key parts and value shape are
  // unchanged; the key rotates once on deploy (one cache miss).
  // Re-pinned 2026-10-26 (ordering visibility, migration 0413, design 7.2): the
  // wrapper is now made per call so its entry carries the organization's tag
  // (orders-new-v2-catalog:<org>, expired with { expire: 0 } by Show or Hide),
  // the value is { rows, readStartedAt } for the freshness overlay, the items
  // read leaves out hidden items, and the key part is bumped to v4 so no entry
  // holding a hidden item, or in the old shape, outlives the deploy.
  // Re-pinned again in the 0413 review fix round (F1): the options gain the
  // per-(organization, warehouse) tag a Show or Hide expires. The callback
  // and the key parts are unchanged, so the cache key (callback text + key
  // parts + arguments) is too and no warm entry goes cold on deploy; tags are
  // checked at read time from the call site's list.
  loadCatalogItemsCached: '44e54eeed6837b7fca2492c2bfa3ced644137e2d05630a37fb4d84295a3ce142',
  // Re-pinned by perf/order-catalog-signs-the-shown-photos (F11-2): the thumb map is a whole entry or a marker and a piece entry; the key part is thumbmap-v4.
  // Re-pinned by fix/photo-edits-refresh-the-order-photo-maps: the maps' wrappers are made per call so each entry also carries the organization's photo-map tag; callbacks, keys, lifetimes and values are unchanged.
  // Re-pinned by chore/order-photo-maps-state-their-keys: the maps' wrappers now take stated, named callbacks and constant key parts (orders-new-catalog.stated-keys.test.ts pins them).
  loadCatalogThumbMapEntryCached: '5951ff0d044c1abff25e9aef3cfa9a83876d95131cdb227894ecfa944470c4bf',
  loadCatalogThumbMapPieceCached: 'ccd6e0ad277e1e0a8cf079b0888512a6486b38e9bdafb8393a54053a8745115f',
  // Re-pinned 2026-11-01 (B47 part B): the warehouse's links are read page by
  // page, ordered by charter, and a failed page names its PostgREST cause, so
  // a warehouse past 1000 links lists every delivery site (here and in the
  // phone's order sites). The value's shape and the key parts are unchanged;
  // the callback edit rotates the key once on deploy, and the first visit per
  // warehouse after it is cold (the prewarm cron refills it).
  // Re-pinned again in B47's review round: the sites are returned by name,
  // then id (the returns chooser's rule), not in the charter order the pages
  // are read in, because the web site picker and the phone's site sheet list
  // them as given and a charter id is a random uuid. Same release as part B,
  // so the key still rotates once on deploy; shape and key parts unchanged.
  // Re-pinned a third time in B47's decisions round (2026-11-01): the read
  // passes { cap: LOOKUP_ROW_CEILING } and reports reaching it, because
  // paging removed the 1000-row bound PostgREST had put on it. unstable_cache
  // hashes this callback's text, so the edit rotates the key; all of #443
  // ships in one deploy, so it still rotates only once. Shape and key parts
  // unchanged.
  // Re-pinned by perf/large-cached-lists-stay-cacheable (F11-3): the read moved into readWarehouseSites and a sites list past the entry budget answers a marker, its pieces stored under the same tag and time to live; value, key parts and tag are unchanged for a list under the budget.
  loadChartersForWarehouseCached:
    '1cdec46f158d398590bab914f4f477eeea32152025c6a599082e48dc5dc662d2',
};

function initializerHashes(): Record<string, string> {
  const src = readFileSync(FILE, 'utf8');
  const sf = ts.createSourceFile(FILE, src, ts.ScriptTarget.Latest, true);
  const out: Record<string, string> = {};
  const visit = (n: ts.Node) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text in PINS &&
      n.initializer
    ) {
      out[n.name.text] = createHash('sha256').update(n.initializer.getText(sf)).digest('hex');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe('the cached storefront loaders are unedited', () => {
  it('each cached callback has the source text its cache key was built from', () => {
    expect(initializerHashes()).toEqual(PINS);
  });

  it('control: an edit to a callback changes its hash', () => {
    const edited = "unstable_cache(async () => 1, ['k'])";
    const hash = createHash('sha256').update(edited).digest('hex');
    expect(Object.values(PINS)).not.toContain(hash);
  });
});
