import { readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { declarationPin } from '@/test/stated-cache-key';

// The marker answer lets one read of the map make both wrappers (the whole
// entry, then each piece); the mock records what each unstable_cache call got.
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({
  unstable_cache: vi.fn((_fn: unknown, keys: string[]) => async () =>
    String(keys[0]).includes('piece')
      ? { signedAt: new Date().toISOString(), media: {} }
      : { cacheSplit: 2 },
  ),
  revalidateTag: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import { unstable_cache } from 'next/cache';

import {
  loadCatalogThumbMapCached,
  ORDERS_NEW_THUMB_MAP_KEY,
  ORDERS_NEW_THUMB_MAP_PIECE_KEY,
} from './orders-new-catalog';

const FILE = path.resolve(__dirname, 'orders-new-catalog.ts');
const ORG = '00000000-0000-4000-8000-0000000000a1';
const WH = '00000000-0000-4000-8000-0000000000b1';

type Call = [(...a: unknown[]) => unknown, string[], { revalidate: number; tags: string[] }];

describe('orders-new-catalog.ts photo maps state their own keys', () => {
  it('the whole-map wrapper answers its constant from toString, and the key part is that constant', async () => {
    await loadCatalogThumbMapCached(ORG, WH);
    const calls = vi.mocked(unstable_cache).mock.calls as unknown as Call[];
    expect(ORDERS_NEW_THUMB_MAP_KEY).toBe('orders-new-thumbmap-v5');
    const call = calls.find(([, keys]) => keys[0] === ORDERS_NEW_THUMB_MAP_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(ORDERS_NEW_THUMB_MAP_KEY);
    expect(call![1]).toEqual([ORDERS_NEW_THUMB_MAP_KEY]);
    expect(call![2].tags).toEqual(['orders-new-thumbmap', `orders-photo-map:${ORG}`]);
    expect(call![2].revalidate).toBe(4 * 60 * 60);
  });

  it('the piece wrapper answers its constant from toString, and the key part is that constant', async () => {
    await loadCatalogThumbMapCached(ORG, WH);
    const calls = vi.mocked(unstable_cache).mock.calls as unknown as Call[];
    expect(ORDERS_NEW_THUMB_MAP_PIECE_KEY).toBe('orders-new-thumbmap-piece-v2');
    const call = calls.find(([, keys]) => keys[0] === ORDERS_NEW_THUMB_MAP_PIECE_KEY);
    expect(call).toBeDefined();
    expect(String(call![0])).toBe(ORDERS_NEW_THUMB_MAP_PIECE_KEY);
    expect(call![1]).toEqual([ORDERS_NEW_THUMB_MAP_PIECE_KEY]);
    expect(call![2].tags).toEqual(['orders-new-thumbmap', `orders-photo-map:${ORG}`]);
    expect(call![2].revalidate).toBe(4 * 60 * 60);
  });

  it('the two keys differ, and neither was ever a key in use', () => {
    expect(ORDERS_NEW_THUMB_MAP_KEY).not.toBe(ORDERS_NEW_THUMB_MAP_PIECE_KEY);
    // Used before: thumbmap-v1..v4 and thumbmap-piece-v1 (as key parts, with the compiled text).
    expect(ORDERS_NEW_THUMB_MAP_KEY).not.toMatch(/thumbmap-v[1-4]$/);
    expect(ORDERS_NEW_THUMB_MAP_PIECE_KEY).not.toBe('orders-new-thumbmap-piece-v1');
    expect(ORDERS_NEW_THUMB_MAP_KEY).toMatch(/^[a-z]+(-[a-z]+)*-v\d+$/);
    expect(ORDERS_NEW_THUMB_MAP_PIECE_KEY).toMatch(/^[a-z]+(-[a-z]+)*-v\d+$/);
  });

  it('every unstable_cache call in the file is stated, or is one of the named calls not yet stated', () => {
    const sf = ts.createSourceFile(FILE, readFileSync(FILE, 'utf8'), ts.ScriptTarget.Latest, true);
    const seen: Array<{ stated: boolean; key: string }> = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'unstable_cache') {
        const [cb, keys] = n.arguments;
        // Stated: the callback is one of the module-level wrappers whose
        // toString is defined (named ...Keyed), and the key part is the constant.
        const stated =
          ts.isIdentifier(cb!) &&
          /Keyed$/.test(cb.text) &&
          ts.isArrayLiteralExpression(keys!) &&
          keys.elements.length === 1 &&
          ts.isIdentifier(keys.elements[0]!);
        seen.push({ stated, key: keys!.getText(sf) });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    // A new unstable_cache call that is neither stated nor on this list fails here:
    // state its key (see ORDERS_NEW_THUMB_MAP_KEY) or put it on the list on purpose.
    const NOT_STATED_YET = [
      "['orders-new-v2-catalog-v4']",
      "['orders-new-v2-charters-v2']",
      "['orders-new-v2-charters-piece-v1']",
    ];
    expect(seen.filter((c) => c.stated).map((c) => c.key)).toEqual([
      '[ORDERS_NEW_THUMB_MAP_KEY]',
      '[ORDERS_NEW_THUMB_MAP_PIECE_KEY]',
    ]);
    expect(seen.filter((c) => !c.stated).map((c) => c.key).sort()).toEqual([...NOT_STATED_YET].sort());
  });

  it('the builders and their keys are pinned: an edit asks, in the same commit, whether to bump a key', () => {
    // The keys no longer move with the compiled text, so a change to what a
    // map answers (or to how long it lives) must bump its constant by hand.
    // Update the pin with the bump, or with a note in the commit that the
    // answer is unchanged.
    const pin = declarationPin(FILE, [
      'THUMB_SIGNED_URL_TTL_SEC',
      'THUMB_TRANSFORM_WIDTH',
      'TRANSFORM_SIGN_CONCURRENCY',
      'SIGN_FAILURE_THROW_RATIO',
      'buildCatalogThumbMap',
      'ORDERS_NEW_THUMB_MAP_KEY',
      'ORDERS_NEW_THUMB_MAP_PIECE_KEY',
      'buildCatalogThumbMapOrMarker',
      'buildCatalogThumbMapPiece',
      'buildCatalogThumbMapKeyed',
      'buildCatalogThumbMapPieceKeyed',
      'loadCatalogThumbMapEntryCached',
      'loadCatalogThumbMapPieceCached',
      'loadCatalogThumbMapCached',
    ]);
    expect(pin).toBe(ORDERS_NEW_THUMB_MAP_PIN);
  });
});

const ORDERS_NEW_THUMB_MAP_PIN = '4e11d4bd178803a48cef38e7f0d34562dd0c35c2e378a6890cb402e6d564ab67';
