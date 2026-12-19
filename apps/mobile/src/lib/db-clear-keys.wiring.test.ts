import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { BUNDLE_REFILL_META_KEY } from './bundle-refill';
import { CACHE_USER_META_KEY, PHOTOS_PENDING_META_KEY } from './cache-owner';
import { ENABLED_MODULES_META_KEY } from './enabled-modules';
import { FULL_PULL_OWED_META_KEY, PULL_PROGRESS_META_KEY } from './snapshot-paging';
import { EFFECTIVE_PERMISSIONS_META_KEY } from './use-effective-permissions';
import { WAREHOUSE_SCOPE_META_KEY } from './warehouse-scope';

// Both key-owning modules import './db' (expo-sqlite, native) and
// use-effective-permissions also imports './api' (supabase + expo-constants).
// vitest runs in node, so both are mocked wholesale — we only want the
// exported meta-key CONSTANTS, not any runtime behaviour. vi.mock is hoisted
// above the imports by vitest's transform, so declaring it after them keeps
// import order lint-clean (same shape as warehouse-scope.test.ts).
vi.mock('./db', () => ({ getMeta: vi.fn(), setMeta: vi.fn() }));
vi.mock('./api', () => ({ api: vi.fn() }));

/**
 * ORG-SCOPED META MUST BE CLEARED ON AN ORG SWITCH — WIRING PINS.
 *
 * `clearOrgScopedTables` (db.ts) is the single wipe shared by `deleteOrgData`
 * (org switch) and `wipeForSignOut` (sign-out). It dropped the cached data
 * TABLES and two meta keys, but not the other two org-scoped meta keys that
 * sync.ts persists on every pull: `effective_permissions` and
 * `warehouse_scope`. The forced post-switch pull is fire-and-forget, so with
 * no network the previous org's values simply stood: the Items banner read
 * "You're viewing <Org A warehouse> only" under Org B, and the drawer was
 * gated by Org A's permission set. Cosmetic (the API enforces both server
 * side) but false — and it survived app relaunches, because the values are
 * persisted, not in-memory.
 *
 * These are source-level pins because this repo has no SQLite harness in
 * vitest (db.ts loads expo-sqlite at import). Two pins:
 *
 *   1. every meta key sync.ts PERSISTS is a key clearOrgScopedTables CLEARS —
 *      derived from sync.ts itself, so a fifth org-scoped key added later is
 *      caught here rather than shipping as the same bug again;
 *   2. the literals in db.ts are the exported constants, so renaming a key at
 *      its source cannot silently un-pin the wipe.
 *
 * ONE PERSISTED KEY IS KEPT ON PURPOSE: `cache_user_id`, the record of whose
 * cache this is (cache-owner.ts). deleteOrgData (a workspace switch, the
 * workspace repair, Settings > Offline cache > Clear) keeps the account and
 * its photos, so it keeps the record too. Only the wipes of an account leaving
 * the device, whose callers clear the photos first, forget it (wipeForSignOut,
 * wipeForEviction). Pinned in (3) below; executed end to end in
 * cache-owner.sqlite.test.ts.
 *
 * NOR THE RECORD OF A PHOTO CLEAR STILL OWED (`cache_photos_pending`, B18
 * review of 254fb9c72): written with the owner by setCacheOwner when the
 * reset's or the adopt's photo clear failed, and deleted by markPhotosCleared
 * once a later clear works. The same wipes forget it with the owner, and
 * nothing else touches it. Pinned in (5).
 *
 * AND THE ADOPT FORGETS THE SAME KEYS (B18 review of 43256f0da). A pull that
 * finds no record forgets the cursor and every persisted org-scoped value too
 * (db.ts markCacheUnconfirmed), but not the record, which it then sets: the
 * same list, pinned against sync.ts's writers the same way, in (4).
 */
// Re-pinned by phone/sitting-1215-c: the paged pull adds pull_progress and full_pull_owed to the keys a wipe clears.

const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), 'utf8');

const dbSrc = read('./db.ts');
const syncSrc = read('./sync.ts');

/** The code without comments. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** One db.ts function, comments stripped: from its declaration to the next
 *  `}` at column 0. */
function fnBody(declaration: string): string {
  const src = code(dbSrc);
  const start = src.indexOf(declaration);
  expect(start, declaration).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf('\n}\n', start));
}

/** Keys sync.ts persists that a wipe keeps on purpose (see the header). */
const KEPT_BY_THE_WIPE = [CACHE_USER_META_KEY];

/** The body of clearOrgScopedTables — the delete block, comments stripped. */
function clearBody(src: string): string {
  const start = src.indexOf('async function clearOrgScopedTables(');
  expect(start).toBeGreaterThan(-1);
  const open = src.indexOf('{', start);
  // The function body is a single template literal passed to execAsync; the
  // next top-level `}` at column 0 ends it.
  const end = src.indexOf('\n}', open);
  expect(end).toBeGreaterThan(open);
  return src.slice(open, end);
}

/** Resolve `setMeta(X)` arguments in sync.ts to the literal meta key. */
const KEY_BY_CONSTANT: Record<string, string> = {
  BUNDLE_REFILL_META_KEY,
  CACHE_USER_META_KEY,
  ENABLED_MODULES_META_KEY,
  EFFECTIVE_PERMISSIONS_META_KEY,
  FULL_PULL_OWED_META_KEY,
  PULL_PROGRESS_META_KEY,
  WAREHOUSE_SCOPE_META_KEY,
};

function persistedMetaKeys(src: string): string[] {
  const keys = new Set<string>();
  for (const m of src.matchAll(/setMeta\(\s*(?:'([^']+)'|([A-Z0-9_]+))\s*,/g)) {
    const literal = m[1];
    if (literal) {
      keys.add(literal);
      continue;
    }
    const constant = m[2] as string;
    const resolved = KEY_BY_CONSTANT[constant];
    // A new constant nobody taught this test about is itself a failure — the
    // whole point is that the clear list cannot fall behind sync.ts.
    expect(resolved, `unknown meta-key constant ${constant} in sync.ts`).toBeTruthy();
    keys.add(resolved as string);
  }
  return [...keys];
}

describe('clearOrgScopedTables clears every org-scoped meta key sync.ts persists', () => {
  const body = clearBody(dbSrc);
  const persisted = persistedMetaKeys(syncSrc);

  // S75 added bundles_refill: the kits a pull found missing (bundle-refill.ts).
  it('sync.ts persists the eight keys we know about (guard on the guard)', () => {
    expect(persisted.sort()).toEqual(
      [
        'bundles_refill',
        'cache_user_id',
        'effective_permissions',
        'enabled_modules',
        'full_pull_owed',
        'last_synced_at',
        'pull_progress',
        'warehouse_scope',
      ].sort(),
    );
  });

  it.each([
    'last_synced_at',
    'enabled_modules',
    'effective_permissions',
    'warehouse_scope',
    'bundles_refill',
    'pull_progress',
    'full_pull_owed',
  ])(
    'clears %s',
    (key) => {
      expect(body).toContain(`delete from meta where key = '${key}';`);
    },
  );

  it('clears every key sync.ts writes, including any added later, except the record of whose cache it is', () => {
    const missing = persisted.filter(
      (k) =>
        !KEPT_BY_THE_WIPE.includes(k) && !body.includes(`delete from meta where key = '${k}';`),
    );
    expect(missing).toEqual([]);
  });
});

describe('(3) the record of whose cache it is outlives a wipe that keeps the photos', () => {
  // Mutation caught: clearOrgScopedTables, or deleteOrgData on its own,
  // forgetting the record again (B18 review, 2026-10-24).
  it('clearOrgScopedTables, and so deleteOrgData, keeps it', () => {
    const body = clearBody(dbSrc);
    expect(body).not.toContain(CACHE_USER_META_KEY);
    expect(body).not.toContain('CACHE_USER_META_KEY');
    expect(fnBody('export async function deleteOrgData(')).not.toMatch(
      /forgetCacheOwner|cache_user_id|CACHE_USER_META_KEY/,
    );
  });

  // Mutation caught: a failed photo clear forgetting the record again
  // (setCacheOwner(null), as at 254fb9c72): the next account then adopted the
  // live account's rows instead of resetting them.
  it('only the sign-out and the eviction wipes forget it, inside their own transaction', () => {
    expect(fnBody('export async function wipeForSignOut(')).toContain(
      'await forgetCacheOwner(db);',
    );
    expect(fnBody('export async function wipeForEviction(')).toContain(
      'await forgetCacheOwner(db);',
    );
    expect([...code(dbSrc).matchAll(/forgetCacheOwner\(db\)/g)]).toHaveLength(2);
    expect(fnBody('export async function setCacheOwner(')).not.toMatch(
      /forgetCacheOwner|null|delete from meta where key = \?', \[CACHE_USER_META_KEY\]/,
    );
  });

  it('forgetCacheOwner and setCacheOwner use the constant sync.ts reads and stamps', () => {
    expect(fnBody('async function forgetCacheOwner(')).toContain(
      "'delete from meta where key = ?', [CACHE_USER_META_KEY]",
    );
    expect(fnBody('export async function setCacheOwner(')).toMatch(
      /\[\s*CACHE_USER_META_KEY,\s*userId,?\s*\]/,
    );
    expect(code(syncSrc)).toContain('await setMeta(CACHE_USER_META_KEY, liveUserId)');
    expect(code(syncSrc)).toContain('await setCacheOwner(liveUserId, photosCleared);');
  });

  // Mutation caught: any other module writing or deleting the record, which
  // would let a wipe elsewhere leave photos with no owner recorded.
  it('no other phone source reads, writes or deletes it', () => {
    const root = path.resolve(__dirname, '../..');
    const sources = (dir: string): string[] =>
      readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = path.join(dir, e.name);
        if (e.isDirectory())
          return e.name === 'node_modules' || e.name === '__fixtures__' ? [] : sources(rel);
        return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [rel] : [];
      });
    const touching = [...sources('src'), ...sources('app')].filter((f) =>
      /cache_user_id|CACHE_USER_META_KEY/.test(code(readFileSync(path.join(root, f), 'utf8'))),
    );
    expect(touching.sort()).toEqual(
      ['src/lib/cache-owner.ts', 'src/lib/db.ts', 'src/lib/sync.ts'].map((f) => path.normalize(f)),
    );
  });
});

describe('(4) the adopt forgets the same org-scoped keys, and never the record', () => {
  const body = fnBody('export async function markCacheUnconfirmed(');
  const persisted = persistedMetaKeys(syncSrc);

  // Mutation caught: the adopt keeping the cursor (a delta pull on another
  // account's timeline sweeps nothing) or any persisted value, or a key added
  // to sync.ts later and left out here.
  it('forgets every key sync.ts writes, except the record of whose cache it is', () => {
    const missing = persisted.filter(
      (k) =>
        !KEPT_BY_THE_WIPE.includes(k) && !body.includes(`delete from meta where key = '${k}';`),
    );
    expect(missing).toEqual([]);
    expect(body).not.toMatch(/cache_user_id|CACHE_USER_META_KEY|forgetCacheOwner/);
  });

  it('marks every stamped table, and deletes no row', () => {
    for (const table of ['items', 'purchase_orders', 'cycle_counts', 'bundles']) {
      expect(body).toContain(`update ${table} set last_synced_at = \${UNCONFIRMED_ROW_STAMP};`);
    }
    expect(body).not.toMatch(/delete from (?!meta\b)/);
  });
});

describe('(5) the record of a photo clear still owed goes with the owner record, and nowhere else', () => {
  // Mutation caught: the owner recorded without the clear owed, or the two
  // written apart (an app closed between them would leave one).
  it('setCacheOwner writes it with the owner, in one queued write: set when the clear failed, deleted when it worked', () => {
    const body = fnBody('export async function setCacheOwner(');
    expect(body).toContain('await queuedWrite(async (db) => {');
    expect(body).toMatch(
      /if \(photosCleared\)\s*\{?\s*await db\.runAsync\('delete from meta where key = \?', \[PHOTOS_PENDING_META_KEY\]\);/,
    );
    expect(body).toMatch(/\[\s*PHOTOS_PENDING_META_KEY,\s*userId,?\s*\]/);
    expect(body.match(/queuedWrite\(/g)).toHaveLength(1);
  });

  it('markPhotosCleared deletes it alone, in a queued write', () => {
    const body = fnBody('export async function markPhotosCleared(');
    expect(body).toContain('queuedWrite(');
    expect(body).toContain("'delete from meta where key = ?', [PHOTOS_PENDING_META_KEY]");
    expect(body).not.toContain('CACHE_USER_META_KEY');
  });

  // Mutation caught: a sign-out or an eviction that forgets the owner and
  // keeps the clear owed, or the reverse.
  it('the sign-out and the eviction forget it with the owner; the same-account wipe and the adopt keep it', () => {
    expect(fnBody('async function forgetCacheOwner(')).toContain(
      "'delete from meta where key = ?', [PHOTOS_PENDING_META_KEY]",
    );
    expect(clearBody(dbSrc)).not.toMatch(/cache_photos_pending|PHOTOS_PENDING_META_KEY/);
    expect(fnBody('export async function markCacheUnconfirmed(')).not.toMatch(
      /cache_photos_pending|PHOTOS_PENDING_META_KEY/,
    );
    expect(fnBody('export async function deleteOrgData(')).not.toMatch(
      /cache_photos_pending|PHOTOS_PENDING_META_KEY/,
    );
    expect(PHOTOS_PENDING_META_KEY).toBe('cache_photos_pending');
  });

  it('no other phone source reads, writes or deletes it', () => {
    const root = path.resolve(__dirname, '../..');
    const sources = (dir: string): string[] =>
      readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = path.join(dir, e.name);
        if (e.isDirectory())
          return e.name === 'node_modules' || e.name === '__fixtures__' ? [] : sources(rel);
        return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [rel] : [];
      });
    const touching = [...sources('src'), ...sources('app')].filter((f) =>
      /cache_photos_pending|PHOTOS_PENDING_META_KEY/.test(
        code(readFileSync(path.join(root, f), 'utf8')),
      ),
    );
    expect(touching.sort()).toEqual(
      ['src/lib/cache-owner.ts', 'src/lib/db.ts', 'src/lib/sync.ts'].map((f) => path.normalize(f)),
    );
  });
});

describe('the cleared literals are the exported constants', () => {
  const body = clearBody(dbSrc);

  it.each([
    ['enabled_modules', ENABLED_MODULES_META_KEY],
    ['effective_permissions', EFFECTIVE_PERMISSIONS_META_KEY],
    ['warehouse_scope', WAREHOUSE_SCOPE_META_KEY],
  ])('%s is still the constant the reader uses', (literal, constant) => {
    expect(constant).toBe(literal);
    expect(body).toContain(`delete from meta where key = '${constant}';`);
  });
});
