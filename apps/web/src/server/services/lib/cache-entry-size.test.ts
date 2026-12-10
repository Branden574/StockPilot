import { beforeEach, describe, expect, it, vi } from 'vitest';

const { reportError } = vi.hoisted(() => ({
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import {
  CACHE_ENTRY_LIMIT_BYTES,
  CACHE_ENTRY_REPORT_INTERVAL_MS,
  CACHE_ENTRY_WARN_BYTES,
  cacheEntryBytes,
  resetCacheEntryReportsForTest,
  tripCacheEntrySize,
} from './cache-entry-size';

/**
 * F11-3: Next stores no unstable_cache entry over 2 MB, silently. Every large
 * entry reports to the error reporter once it passes 75 % of that.
 */
describe('cache entry size tripwire', () => {
  beforeEach(() => {
    reportError.mockClear();
    resetCacheEntryReportsForTest();
    vi.useRealTimers();
  });

  it('the warning line is 75 % of the 2 MB limit', () => {
    expect(CACHE_ENTRY_LIMIT_BYTES).toBe(2 * 1024 * 1024);
    expect(CACHE_ENTRY_WARN_BYTES).toBe(1.5 * 1024 * 1024);
  });

  it('measures the way Next does: the value JSON-encoded twice', () => {
    const value = { a: 'x"y' };
    expect(cacheEntryBytes(value)).toBe(JSON.stringify(JSON.stringify(value)).length);
  });

  it('under the line: nothing is reported', async () => {
    const hit = await tripCacheEntrySize({
      entry: 'x',
      bytes: CACHE_ENTRY_WARN_BYTES,
      organizationId: 'org-1',
      warehouseId: 'wh-1',
    });
    expect(hit).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('over the line: one warning with entry, bytes, org and warehouse only', async () => {
    const hit = await tripCacheEntrySize({
      entry: 'items_list_dataset',
      bytes: CACHE_ENTRY_WARN_BYTES + 1,
      organizationId: 'org-1',
      warehouseId: 'wh-1',
      count: 42,
    });
    expect(hit).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);
    const [err, context] = reportError.mock.calls[0] as unknown as [Error, Record<string, unknown>];
    expect(err.message).toBe('A cache entry is near the 2 MB limit');
    expect(context).toEqual({
      tag: 'cache_entry_size.items_list_dataset',
      level: 'warning',
      organizationId: 'org-1',
      extra: {
        entry: 'items_list_dataset',
        bytes: CACHE_ENTRY_WARN_BYTES + 1,
        limitBytes: CACHE_ENTRY_LIMIT_BYTES,
        warehouseId: 'wh-1',
        count: 42,
      },
    });
  });

  it('a tag override keeps an older alert name', async () => {
    await tripCacheEntrySize({
      entry: 'orders_new_catalog',
      tag: 'orders_new.catalog_entry_size',
      bytes: CACHE_ENTRY_LIMIT_BYTES,
      organizationId: 'org-1',
      warehouseId: 'wh-1',
    });
    expect((reportError.mock.calls[0]?.[1] as { tag: string }).tag).toBe(
      'orders_new.catalog_entry_size',
    );
  });

  it('at most once an hour per entry, organization and warehouse', async () => {
    vi.useFakeTimers();
    const base = { entry: 'e', bytes: CACHE_ENTRY_LIMIT_BYTES, organizationId: 'o' };
    await tripCacheEntrySize({ ...base, warehouseId: 'w1' });
    await tripCacheEntrySize({ ...base, warehouseId: 'w1' });
    expect(reportError).toHaveBeenCalledTimes(1);

    // another warehouse, another org and another entry each report once
    await tripCacheEntrySize({ ...base, warehouseId: 'w2' });
    await tripCacheEntrySize({ ...base, organizationId: 'o2', warehouseId: 'w1' });
    await tripCacheEntrySize({ ...base, entry: 'e2', warehouseId: 'w1' });
    expect(reportError).toHaveBeenCalledTimes(4);

    vi.advanceTimersByTime(CACHE_ENTRY_REPORT_INTERVAL_MS - 1);
    await tripCacheEntrySize({ ...base, warehouseId: 'w1' });
    expect(reportError).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(1);
    await tripCacheEntrySize({ ...base, warehouseId: 'w1' });
    expect(reportError).toHaveBeenCalledTimes(5);
  });

  it('a warehouse-less entry reports without a warehouse id', async () => {
    await tripCacheEntrySize({
      entry: 'items_list_lookups',
      bytes: CACHE_ENTRY_LIMIT_BYTES,
      organizationId: 'org-1',
      warehouseId: null,
    });
    const extra = (reportError.mock.calls[0]?.[1] as { extra: Record<string, unknown> }).extra;
    expect(extra.warehouseId).toBeNull();
  });

  it('an organization given as a lookup is resolved only when a report is due', async () => {
    const lookup = vi.fn(async () => 'org-9');
    await tripCacheEntrySize({ entry: 'e', bytes: 10, organizationId: lookup, warehouseId: 'w' });
    expect(lookup).not.toHaveBeenCalled();

    const over = { entry: 'e', bytes: CACHE_ENTRY_LIMIT_BYTES, organizationId: lookup, warehouseId: 'w' };
    await tripCacheEntrySize(over);
    await tripCacheEntrySize(over);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect((reportError.mock.calls[0]?.[1] as { organizationId: string }).organizationId).toBe('org-9');
  });

  it('a failing organization lookup still reports, with no organization', async () => {
    await tripCacheEntrySize({
      entry: 'e',
      bytes: CACHE_ENTRY_LIMIT_BYTES,
      organizationId: async () => {
        throw new Error('db down');
      },
      warehouseId: 'w',
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect((reportError.mock.calls[0]?.[1] as { organizationId: unknown }).organizationId).toBeNull();
  });

  it('never throws, even when the reporter does', async () => {
    reportError.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    await expect(
      tripCacheEntrySize({ entry: 'e', bytes: CACHE_ENTRY_LIMIT_BYTES, organizationId: 'o', warehouseId: 'w' }),
    ).resolves.toBe(true);
  });
});
