import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  forgetAllPublicCatalogs,
  forgetOrgPublicCatalogs,
  forgetPublicCatalog,
  keptPublicCatalog,
  keptPublicCatalogSize,
  PUBLIC_CATALOG_KEEP_MS,
  PUBLIC_CATALOG_MAX_ITEMS,
  replaceKeptPublicCatalog,
  type PublicCatalogKey,
} from './public-catalog-memory';

/**
 * A public request link's item details, kept in one server instance's
 * memory: 60 s from the read, keyed by link, organization, warehouse and
 * display mode, capped by the items held in all, expired entries removed on
 * every call, dropped at once by a link or organization change on this
 * instance, and never kept when the read fails. Made-up ids only.
 */

const key = (over: Partial<PublicCatalogKey> = {}): PublicCatalogKey => ({
  linkId: 'link-1',
  organizationId: 'org-1',
  warehouseId: 'wh-1',
  availabilityDisplay: 'exact',
  ...over,
});

/** A loader that counts its reads and answers `value`. */
function loader<T>(value: T) {
  return vi.fn(async () => value);
}
/** Items counted for an answer that is an array. */
const length = (v: unknown[]) => v.length;
const keep = <T extends unknown[]>(k: PublicCatalogKey, load: () => Promise<T>) =>
  keptPublicCatalog(k, load, length);
/** Lets the answered-read bookkeeping (a `.then` on the read) run. */
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  forgetAllPublicCatalogs();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const seconds = (n: number) => vi.setSystemTime(Date.now() + n * 1000);

describe('expiry', () => {
  it('a second request inside 60 s reads nothing; after 60 s it reads again', async () => {
    const load = loader(['a']);
    expect(await keep(key(), load)).toEqual(['a']);
    seconds(59);
    expect(await keep(key(), load)).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);

    seconds(1);
    const fresh = loader(['b']);
    expect(await keep(key(), fresh)).toEqual(['b']);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(PUBLIC_CATALOG_KEEP_MS).toBe(60_000);
  });

  it('every call removes every expired entry, whatever key it asks for', async () => {
    await keep(key({ warehouseId: 'wh-a' }), loader(['a', 'b']));
    await keep(key({ warehouseId: 'wh-b' }), loader(['c']));
    await settle();
    expect(keptPublicCatalogSize()).toEqual({ entries: 2, items: 3 });

    seconds(60);
    await keep(key({ warehouseId: 'wh-c' }), loader(['d']));
    await settle();
    expect(keptPublicCatalogSize()).toEqual({ entries: 1, items: 1 });
  });

  it('requests that arrive while a read runs share it', async () => {
    let finish: (v: string[]) => void = () => {};
    const load = vi.fn(() => new Promise<string[]>((r) => (finish = r)));
    const first = keep(key(), load);
    const second = keep(key(), load);
    finish(['a']);
    expect(await first).toEqual(['a']);
    expect(await second).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a read that fails is not kept: every request that shared it fails, and the next one reads again', async () => {
    const failing = vi.fn(async (): Promise<string[]> => {
      throw new Error('details read failed');
    });
    const a = keep(key(), failing);
    const b = keep(key(), failing);
    await expect(a).rejects.toThrow('details read failed');
    await expect(b).rejects.toThrow('details read failed');
    await settle();
    expect(keptPublicCatalogSize()).toEqual({ entries: 0, items: 0 });

    const load = loader(['a']);
    expect(await keep(key(), load)).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('key separation', () => {
  it('two links, two warehouses, two display modes and two organizations never share an entry', async () => {
    const keys = [
      key(),
      key({ linkId: 'link-2' }),
      key({ warehouseId: 'wh-2' }),
      key({ availabilityDisplay: 'bucket' }),
      key({ organizationId: 'org-2' }),
    ];
    for (const [i, k] of keys.entries()) {
      expect(await keep(k, loader([`v${i}`]))).toEqual([`v${i}`]);
    }
    for (const [i, k] of keys.entries()) {
      const unused = loader(['never']);
      expect(await keep(k, unused)).toEqual([`v${i}`]);
      expect(unused).not.toHaveBeenCalled();
    }
  });
});

describe('item cap', () => {
  it('keeps at most PUBLIC_CATALOG_MAX_ITEMS items in all, dropping the oldest entries first', async () => {
    const full = Array.from({ length: 500 }, (_, i) => `item-${i}`);
    const links = PUBLIC_CATALOG_MAX_ITEMS / 500;
    for (let i = 0; i < links + 2; i += 1) {
      await keep(key({ linkId: `link-${i}` }), loader(full));
      await settle();
    }
    expect(keptPublicCatalogSize()).toEqual({ entries: links, items: PUBLIC_CATALOG_MAX_ITEMS });

    // The two oldest were dropped; the newest is still kept.
    const oldest = loader(['read again']);
    expect(await keep(key({ linkId: 'link-0' }), oldest)).toEqual(['read again']);
    const newest = loader(['never']);
    expect(await keep(key({ linkId: `link-${links + 1}` }), newest)).toBe(full);
    expect(newest).not.toHaveBeenCalled();
  });

  it('counts items, not entries: many small catalogs stay where few large ones would not', async () => {
    for (let i = 0; i < 200; i += 1) {
      await keep(key({ linkId: `small-${i}` }), loader([`only-${i}`]));
    }
    await settle();
    expect(keptPublicCatalogSize()).toEqual({ entries: 200, items: 200 });
  });

  it('an empty answer still counts as one, so empty entries are bounded too', async () => {
    await keep(key(), loader([]));
    await settle();
    expect(keptPublicCatalogSize()).toEqual({ entries: 1, items: 1 });
  });

  it('the cap is sized for ten full links (500 items each)', () => {
    expect(PUBLIC_CATALOG_MAX_ITEMS).toBe(5_000);
  });
});

describe('replacing an answer that no longer covers the view', () => {
  it('drops the stale answer and reads again', async () => {
    const stale = await keep(key(), loader(['a']));
    await settle();
    const fresh = loader(['a', 'b']);
    expect(await replaceKeptPublicCatalog(key(), stale, fresh, length)).toEqual(['a', 'b']);
    await settle();
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(keptPublicCatalogSize()).toEqual({ entries: 1, items: 2 });
  });

  it('uses a newer entry another request already started, instead of reading a third time', async () => {
    const stale = await keep(key(), loader(['a']));
    await settle();
    const newer = await replaceKeptPublicCatalog(key(), stale, loader(['a', 'b']), length);
    await settle();
    const unused = loader(['never']);
    expect(await replaceKeptPublicCatalog(key(), stale, unused, length)).toBe(newer);
    expect(unused).not.toHaveBeenCalled();
  });
});

describe('clear on change (this instance)', () => {
  it("a link change drops that link's entries, every warehouse and mode, and no other link's", async () => {
    await keep(key(), loader(['a']));
    await keep(key({ warehouseId: 'wh-2' }), loader(['b']));
    await keep(key({ availabilityDisplay: 'none' }), loader(['c']));
    await keep(key({ linkId: 'link-2' }), loader(['other link']));
    await settle();

    expect(forgetPublicCatalog('link-1')).toBe(3);
    expect(keptPublicCatalogSize()).toEqual({ entries: 1, items: 1 });

    const reread = loader(['fresh']);
    expect(await keep(key(), reread)).toEqual(['fresh']);
    expect(reread).toHaveBeenCalledTimes(1);
    const other = loader(['never']);
    expect(await keep(key({ linkId: 'link-2' }), other)).toEqual(['other link']);
    expect(other).not.toHaveBeenCalled();
  });

  it("an organization change drops every link of that organization, and no other organization's", async () => {
    await keep(key(), loader(['a']));
    await keep(key({ linkId: 'link-2' }), loader(['b']));
    await keep(key({ linkId: 'link-9', organizationId: 'org-2' }), loader(['other org']));

    expect(forgetOrgPublicCatalogs('org-1')).toBe(2);

    const other = loader(['never']);
    expect(await keep(key({ linkId: 'link-9', organizationId: 'org-2' }), other)).toEqual([
      'other org',
    ]);
    expect(other).not.toHaveBeenCalled();
    const reread = loader(['fresh']);
    expect(await keep(key({ linkId: 'link-2' }), reread)).toEqual(['fresh']);
  });

  it('a read that began before a change is not kept after it, and is not counted', async () => {
    let finish: (v: string[]) => void = () => {};
    const slow = vi.fn(() => new Promise<string[]>((r) => (finish = r)));
    const before = keep(key(), slow);
    forgetPublicCatalog('link-1');
    finish(['read before the change']);
    expect(await before).toEqual(['read before the change']);
    await settle();
    expect(keptPublicCatalogSize()).toEqual({ entries: 0, items: 0 });

    const after = loader(['read after the change']);
    expect(await keep(key(), after)).toEqual(['read after the change']);
    expect(after).toHaveBeenCalledTimes(1);
  });
});
