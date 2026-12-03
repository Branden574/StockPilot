import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  forgetAllPublicCatalogs,
  forgetOrgPublicCatalogs,
  forgetPublicCatalog,
  keptPublicCatalog,
  keptPublicCatalogCount,
  PUBLIC_CATALOG_KEEP_MS,
  PUBLIC_CATALOG_MAX_ENTRIES,
  type PublicCatalogKey,
} from './public-catalog-memory';

/**
 * A public request link's catalog, kept in one server instance's memory:
 * 60 s from its read, keyed by link, organization, warehouse and display
 * mode, capped in count, dropped at once by a link or organization change on
 * this instance, and never kept when its read fails. Made-up ids only.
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
  const fn = vi.fn(async () => value);
  return fn;
}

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
    expect(await keptPublicCatalog(key(), load)).toEqual(['a']);
    seconds(59);
    expect(await keptPublicCatalog(key(), load)).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);

    seconds(1);
    const fresh = loader(['b']);
    expect(await keptPublicCatalog(key(), fresh)).toEqual(['b']);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(PUBLIC_CATALOG_KEEP_MS).toBe(60_000);
  });

  it('requests that arrive while a read runs share it', async () => {
    let finish: (v: string[]) => void = () => {};
    const load = vi.fn(() => new Promise<string[]>((r) => (finish = r)));
    const first = keptPublicCatalog(key(), load);
    const second = keptPublicCatalog(key(), load);
    finish(['a']);
    expect(await first).toEqual(['a']);
    expect(await second).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a read that fails is not kept: every request that shared it fails, and the next one reads again', async () => {
    const failing = vi.fn(async () => {
      throw new Error('eligibility read failed');
    });
    const a = keptPublicCatalog(key(), failing);
    const b = keptPublicCatalog(key(), failing);
    await expect(a).rejects.toThrow('eligibility read failed');
    await expect(b).rejects.toThrow('eligibility read failed');
    expect(keptPublicCatalogCount()).toBe(0);

    const load = loader(['a']);
    expect(await keptPublicCatalog(key(), load)).toEqual(['a']);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('key separation', () => {
  it('two links, two warehouses and two display modes never share an entry', async () => {
    const keys = [
      key(),
      key({ linkId: 'link-2' }),
      key({ warehouseId: 'wh-2' }),
      key({ availabilityDisplay: 'bucket' }),
      key({ organizationId: 'org-2' }),
    ];
    for (const [i, k] of keys.entries()) {
      expect(await keptPublicCatalog(k, loader([`v${i}`]))).toEqual([`v${i}`]);
    }
    for (const [i, k] of keys.entries()) {
      const unused = loader(['never']);
      expect(await keptPublicCatalog(k, unused)).toEqual([`v${i}`]);
      expect(unused).not.toHaveBeenCalled();
    }
  });
});

describe('cap', () => {
  it('keeps at most PUBLIC_CATALOG_MAX_ENTRIES, dropping the oldest first', async () => {
    for (let i = 0; i < PUBLIC_CATALOG_MAX_ENTRIES + 5; i += 1) {
      await keptPublicCatalog(key({ warehouseId: `wh-${i}` }), loader([i]));
    }
    expect(keptPublicCatalogCount()).toBe(PUBLIC_CATALOG_MAX_ENTRIES);

    // The five oldest were dropped; the newest is still kept.
    const oldest = loader(['read again']);
    expect(await keptPublicCatalog(key({ warehouseId: 'wh-0' }), oldest)).toEqual(['read again']);
    const newest = loader(['never']);
    expect(
      await keptPublicCatalog(key({ warehouseId: `wh-${PUBLIC_CATALOG_MAX_ENTRIES + 4}` }), newest),
    ).toEqual([PUBLIC_CATALOG_MAX_ENTRIES + 4]);
    expect(newest).not.toHaveBeenCalled();
  });

  it('drops expired entries before live ones when full', async () => {
    await keptPublicCatalog(key({ warehouseId: 'old' }), loader(['old']));
    seconds(61);
    for (let i = 0; i < PUBLIC_CATALOG_MAX_ENTRIES - 1; i += 1) {
      await keptPublicCatalog(key({ warehouseId: `wh-${i}` }), loader([i]));
    }
    // Full: the expired one goes, the first live one stays.
    await keptPublicCatalog(key({ warehouseId: 'one-more' }), loader(['one more']));
    expect(keptPublicCatalogCount()).toBe(PUBLIC_CATALOG_MAX_ENTRIES);
    const firstLive = loader(['never']);
    expect(await keptPublicCatalog(key({ warehouseId: 'wh-0' }), firstLive)).toEqual([0]);
    expect(firstLive).not.toHaveBeenCalled();
  });
});

describe('clear on change (this instance)', () => {
  it("a link change drops that link's entries, every warehouse and mode, and no other link's", async () => {
    await keptPublicCatalog(key(), loader(['a']));
    await keptPublicCatalog(key({ warehouseId: 'wh-2' }), loader(['b']));
    await keptPublicCatalog(key({ availabilityDisplay: 'none' }), loader(['c']));
    await keptPublicCatalog(key({ linkId: 'link-2' }), loader(['other link']));

    expect(forgetPublicCatalog('link-1')).toBe(3);

    const reread = loader(['fresh']);
    expect(await keptPublicCatalog(key(), reread)).toEqual(['fresh']);
    expect(reread).toHaveBeenCalledTimes(1);
    const other = loader(['never']);
    expect(await keptPublicCatalog(key({ linkId: 'link-2' }), other)).toEqual(['other link']);
    expect(other).not.toHaveBeenCalled();
  });

  it("an organization change drops every link of that organization, and no other organization's", async () => {
    await keptPublicCatalog(key(), loader(['a']));
    await keptPublicCatalog(key({ linkId: 'link-2' }), loader(['b']));
    await keptPublicCatalog(
      key({ linkId: 'link-9', organizationId: 'org-2' }),
      loader(['other org']),
    );

    expect(forgetOrgPublicCatalogs('org-1')).toBe(2);

    const other = loader(['never']);
    expect(
      await keptPublicCatalog(key({ linkId: 'link-9', organizationId: 'org-2' }), other),
    ).toEqual(['other org']);
    expect(other).not.toHaveBeenCalled();
    const reread = loader(['fresh']);
    expect(await keptPublicCatalog(key({ linkId: 'link-2' }), reread)).toEqual(['fresh']);
  });

  it('a read that began before a change is not kept after it', async () => {
    let finish: (v: string[]) => void = () => {};
    const slow = vi.fn(() => new Promise<string[]>((r) => (finish = r)));
    const before = keptPublicCatalog(key(), slow);
    forgetPublicCatalog('link-1');
    finish(['read before the change']);
    expect(await before).toEqual(['read before the change']);

    const after = loader(['read after the change']);
    expect(await keptPublicCatalog(key(), after)).toEqual(['read after the change']);
    expect(after).toHaveBeenCalledTimes(1);
  });
});
