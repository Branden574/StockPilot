import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PickRackOption } from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { ServiceError } from '@/server/services/context';

import { PICK_RACKS_READ_LIMIT_MS, readPickRacksForConfirm } from './pick-racks-read';

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));

// The order page's racks for "Mark picking complete" are an optional read:
// they can neither hold the page past the limit nor fail it. Invented ids only.

const ROW: PickRackOption = {
  lineId: 'line-1',
  itemId: 'item-1',
  locationId: 'loc-1',
  locationName: 'RC-A',
  locationKind: 'rack',
  parentName: null,
  quantity: 10,
  listOrder: 1,
  suggestedFor: 5,
  suggestedTake: 5,
  unlistedTake: 0,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(reportError).mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('readPickRacksForConfirm', () => {
  it('answers with the rows when the read answers in time, and leaves no timer behind', async () => {
    await expect(readPickRacksForConfirm(async () => [ROW], 'org-1')).resolves.toEqual([ROW]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is 'failed' once the limit passes, without waiting for the read", async () => {
    let settled: unknown = 'pending';
    void readPickRacksForConfirm(() => new Promise<PickRackOption[]>(() => {}), 'org-1').then(
      (v) => {
        settled = v;
      },
    );
    await vi.advanceTimersByTimeAsync(PICK_RACKS_READ_LIMIT_MS - 1);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('failed');
    expect(reportError).not.toHaveBeenCalled();
  });

  it("a fault is 'failed' and reported; a refusal is 'failed' and not reported; a throw never escapes", async () => {
    await expect(
      readPickRacksForConfirm(async () => Promise.reject(new Error('boom')), 'org-1'),
    ).resolves.toBe('failed');
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), {
      tag: 'orders.pick_racks_failed',
      level: 'warning',
      organizationId: 'org-1',
    });

    vi.mocked(reportError).mockReset();
    await expect(
      readPickRacksForConfirm(
        async () => Promise.reject(new ServiceError('forbidden', 'No access')),
        'org-1',
      ),
    ).resolves.toBe('failed');
    expect(reportError).not.toHaveBeenCalled();

    await expect(
      readPickRacksForConfirm(() => {
        throw new Error('sync');
      }, 'org-1'),
    ).resolves.toBe('failed');
    expect(vi.getTimerCount()).toBe(0);
  });
});
