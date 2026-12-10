import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetUnauthorizedBusForTests,
  notifyUnauthorized,
  PROBE_MIN_INTERVAL_MS,
  setUnauthorizedHandler,
} from './account-eviction';
import { BEACON_MIN_INTERVAL_MS, reportSeen, resetSeenBeaconForTests } from './activity-beacon';
import {
  resetRoleCacheForTests,
  ROLE_REVALIDATE_MS,
  roleNeedsRead,
  storeRole,
} from './role-cache';

// vi.mock is hoisted above the imports.
const api = vi.fn();
const orgHeader = vi.fn();
vi.mock('./api', () => ({
  api: (...a: unknown[]) => api(...a),
  orgHeader: () => orgHeader(),
}));

/**
 * N80: three "at most once per interval" guards keep the time of the last
 * ask in memory, one stamp per clock (monotonic-clock.ts). An ask is due when
 * EITHER clock says the interval has passed, or the wall stamp is in the
 * future: a clock set back must not stop every ask until the clock passes the
 * old time (monotonic side), and a phone that slept (the awake-time clock
 * stops) must ask as on main (wall side). A clock change may let ONE ask
 * through early; the interval then holds again.
 *
 * Fake timers: advanceTimersByTime moves both clocks (time really passes);
 * setSystemTime moves only the wall clock (the phone's clock was changed).
 */

const T0 = new Date('2026-12-01T12:00:00Z').getTime();
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  resetRoleCacheForTests();
  resetSeenBeaconForTests();
  __resetUnauthorizedBusForTests();
  api.mockReset();
  api.mockResolvedValue({ ok: true });
  orgHeader.mockReset();
  orgHeader.mockResolvedValue({ 'X-Organization-Id': 'org-1' });
});
afterEach(() => {
  vi.useRealTimers();
  resetRoleCacheForTests();
  __resetUnauthorizedBusForTests();
});

describe('the role re-read (roleNeedsRead) with the phone clock changed', () => {
  it('a clock set back: the role is re-read once the interval has really passed', () => {
    storeRole('u1', 'o1', 'manager');
    vi.advanceTimersByTime(ROLE_REVALIDATE_MS);
    vi.setSystemTime(T0 - DAY);
    expect(roleNeedsRead('u1', 'o1')).toBe(true);
  });

  it('a clock set back before the interval has passed: one early re-read is allowed, then the interval holds', () => {
    storeRole('u1', 'o1', 'manager');
    vi.advanceTimersByTime(ROLE_REVALIDATE_MS - 1);
    vi.setSystemTime(T0 - DAY);
    expect(roleNeedsRead('u1', 'o1')).toBe(true); // a stamp in the future is due
    storeRole('u1', 'o1', 'manager');
    expect(roleNeedsRead('u1', 'o1')).toBe(false);
    vi.advanceTimersByTime(ROLE_REVALIDATE_MS);
    expect(roleNeedsRead('u1', 'o1')).toBe(true);
  });

  it('a clock set forward: one early re-read is allowed, then the interval holds', () => {
    storeRole('u1', 'o1', 'manager');
    vi.setSystemTime(T0 + DAY);
    expect(roleNeedsRead('u1', 'o1')).toBe(true);
    storeRole('u1', 'o1', 'manager');
    expect(roleNeedsRead('u1', 'o1')).toBe(false);
  });

  it('a small clock set back after the interval has passed (the stamp is still in the past): due by the awake-time clock', () => {
    storeRole('u1', 'o1', 'manager');
    vi.advanceTimersByTime(ROLE_REVALIDATE_MS);
    vi.setSystemTime(T0 + 10_000);
    expect(roleNeedsRead('u1', 'o1')).toBe(true);
  });

  it('SLEPT: the awake-time clock barely moved but the wall clock passed the interval: due', () => {
    storeRole('u1', 'o1', 'manager');
    vi.setSystemTime(T0 + 30 * 60 * 1000); // no timer advance: performance.now stays put
    expect(roleNeedsRead('u1', 'o1')).toBe(true);
  });

  it('no role held, or another identity: always due', () => {
    expect(roleNeedsRead('u1', 'o1')).toBe(true);
    storeRole('u1', 'o1', 'manager');
    expect(roleNeedsRead('u1', 'o2')).toBe(true);
    expect(roleNeedsRead('u2', 'o1')).toBe(true);
  });
});

describe('the last-seen beacon with the phone clock changed', () => {
  it('a clock set back: the next report goes once the interval has really passed', async () => {
    await reportSeen('u1');
    vi.advanceTimersByTime(BEACON_MIN_INTERVAL_MS);
    vi.setSystemTime(T0 - DAY);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('a clock set back before the interval has passed: one early report is allowed, then the interval holds', async () => {
    await reportSeen('u1');
    vi.advanceTimersByTime(BEACON_MIN_INTERVAL_MS - 1);
    vi.setSystemTime(T0 - DAY);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(2);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('a clock set forward: one early report is allowed, then the interval holds', async () => {
    await reportSeen('u1');
    vi.setSystemTime(T0 + DAY);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(2);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('SLEPT: the awake-time clock barely moved but the wall clock passed the interval: reports', async () => {
    await reportSeen('u1');
    vi.setSystemTime(T0 + 30 * 60 * 1000);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('a burst inside the interval still sends one', async () => {
    await Promise.all([reportSeen('u1'), reportSeen('u1'), reportSeen('u1')]);
    vi.advanceTimersByTime(1000);
    await reportSeen('u1');
    expect(api).toHaveBeenCalledTimes(1);
  });
});

describe('the unauthorized probe throttle with the phone clock changed', () => {
  it('a clock set back: the next probe goes once the interval has really passed', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    notifyUnauthorized({ status: 401 });
    vi.advanceTimersByTime(PROBE_MIN_INTERVAL_MS);
    vi.setSystemTime(T0 - DAY);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('a clock set back before the interval has passed: one early probe is allowed, then the interval holds', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    notifyUnauthorized({ status: 401 });
    vi.advanceTimersByTime(PROBE_MIN_INTERVAL_MS - 1);
    vi.setSystemTime(T0 - DAY);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(2);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('a clock set forward: one early probe is allowed, then the interval holds', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    notifyUnauthorized({ status: 401 });
    vi.setSystemTime(T0 + DAY);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(2);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('SLEPT: the awake-time clock barely moved but the wall clock passed the interval: probes', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    notifyUnauthorized({ status: 401 });
    vi.setSystemTime(T0 + 10 * 60 * 1000);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('inside the interval on both clocks: no second probe', () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    notifyUnauthorized({ status: 401 });
    vi.advanceTimersByTime(PROBE_MIN_INTERVAL_MS - 1);
    notifyUnauthorized({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
